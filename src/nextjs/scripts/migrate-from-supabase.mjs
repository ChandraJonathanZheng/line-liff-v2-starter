// One-time copy of existing data from Supabase to Neon, including menu images from Supabase Storage.
// Run `npm run db:setup` first, then: npm run db:migrate-from-supabase
// Needs in .env.local: DATABASE_URL (Neon), SUPABASE_DB_URL, SUPABASE_URL, SUPABASE_SECRET_KEY.
// Rows that already exist in Neon are skipped, so it is safe to run again.
import pg from "pg";

const required = ["DATABASE_URL", "SUPABASE_DB_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Fill these in .env.local first: ${missing.join(", ")}`);
  process.exit(1);
}

const source = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL });
const target = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
await source.connect();
await target.connect();

// Parent tables first so foreign keys are satisfied.
const tables = [
  ["line_users", "line_user_id, display_name, picture_url, created_at, updated_at"],
  ["tenants", "id, name, description, currency_code, ordering_deadline, pickup_notes, payment_notes, owner_line_user_id, is_archived, archived_at, max_order_quantity, created_at, updated_at"],
  ["tenant_members", "tenant_id, line_user_id, role, created_at"],
  ["tenant_orders", "id, tenant_id, menu, quantity, price, notes, ordered_by_line_user_id, ordered_by_name, is_paid, created_at"],
  ["tenant_archives", "id, tenant_id, orders, total_items, total_amount, currency_code, max_order_quantity, archived_by_line_user_id, archived_at"],
  ["tenant_invites", "token, tenant_id, created_by_line_user_id, expires_at, created_at"],
];

try {
  await target.query("begin");
  // Copy rows as they are: the max-order triggers would otherwise reject rows that were valid when written.
  await target.query("alter table tenant_orders disable trigger tenant_orders_max_order");
  await target.query("alter table tenants disable trigger tenants_max_order_not_below_current");
  for (const [table, columns] of tables) {
    const { rows } = await source.query(`select ${columns} from public.${table}`);
    const names = columns.split(", ");
    for (const row of rows) {
      const values = names.map((name) => (name === "orders" ? JSON.stringify(row[name]) : row[name]));
      await target.query(`insert into ${table} (${columns}) values (${names.map((_, index) => `$${index + 1}`).join(", ")}) on conflict do nothing`, values);
    }
    console.log(`${table}: ${rows.length} rows`);
  }
  await target.query("alter table tenant_orders enable trigger tenant_orders_max_order");
  await target.query("alter table tenants enable trigger tenants_max_order_not_below_current");
  await target.query("commit");
} catch (error) {
  await target.query("rollback");
  throw error;
}

// Menu images: download each from Supabase Storage and store it in tenant_menu_images.
const { rows: images } = await source.query("select id, menu_image_path from public.tenants where menu_image_path is not null");
let copied = 0;
for (const { id, menu_image_path: path } of images) {
  const response = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/tenant-menu-images/${path}`, { headers: { Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, apikey: process.env.SUPABASE_SECRET_KEY } });
  if (!response.ok) { console.warn(`Menu image for ${id} skipped (HTTP ${response.status})`); continue; }
  const contentType = (response.headers.get("content-type") || "image/webp").split(";")[0];
  if (!["image/webp", "image/jpeg", "image/png"].includes(contentType)) { console.warn(`Menu image for ${id} skipped (${contentType})`); continue; }
  await target.query(
    "insert into tenant_menu_images (tenant_id, content_type, data) values ($1, $2, $3) on conflict (tenant_id) do update set content_type = excluded.content_type, data = excluded.data, updated_at = now()",
    [id, contentType, Buffer.from(await response.arrayBuffer())],
  );
  await target.query("update tenants set menu_image_updated_at = now() where id = $1", [id]);
  copied += 1;
}
console.log(`menu images: ${copied}/${images.length}`);

await source.end();
await target.end();
