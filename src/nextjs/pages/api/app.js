import { getLineIdentity, LineAuthError } from "../../lib/server/line";
import { getDb, transaction } from "../../lib/server/db";
import { signedMenuImageUrl } from "../../lib/server/menuImageUrl";
import { invoiceMessage, notify, ownerPaidMessage, receiptMessage, reminderMessage } from "../../lib/server/notifications";

// Columns the LINE messages need. Price is read as a number so totals can be computed.
const ORDER_FIELDS = "id, menu, quantity, price::float8 as price, notes, ordered_by_line_user_id, ordered_by_name, is_paid";
const ROOM_FIELDS = "name, currency_code, payment_notes, pickup_notes, owner_line_user_id, ordering_deadline, is_archived";
// A room can send one round of payment reminders per this window.
const REMINDER_COOLDOWN = "1 hour";

// A compressed 1.5 MB WebP becomes roughly 2 MB when encoded as Base64 in JSON.
export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };

const json = (response, status, body) => response.status(status).json(body);
const CURRENCIES = ["TWD", "USD", "IDR", "SGD", "JPY"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class InputError extends Error {}
class ForbiddenError extends Error {}

// Rooms close themselves once their ordering deadline is more than this far in the past.
const AUTO_ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000;

// undefined → leave unchanged, ""/null → unlimited, otherwise a whole number ≥ 1.
function parseMaxOrder(value) {
  if (value === undefined) return { skip: true };
  if (value === null || value === "") return { value: null };
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) return { error: "Maximum order must be a whole number of at least 1." };
  return { value: number };
}

// Trigger errors carry JSON in Postgres' DETAIL field.
const errorDetails = (error) => { try { return JSON.parse(error?.detail || "{}"); } catch { return {}; } };

function parseTenantDetails(body) {
  const name = body.name?.trim();
  const orderingDeadline = body.orderingDeadline ? new Date(body.orderingDeadline) : null;
  const currencyCode = body.currencyCode || "TWD";
  if (!name) throw new InputError("Merchant name is required.");
  if (!CURRENCIES.includes(currencyCode)) throw new InputError("Currency is invalid.");
  if (orderingDeadline && Number.isNaN(orderingDeadline.valueOf())) throw new InputError("Order deadline is invalid.");
  const maxOrder = parseMaxOrder(body.maxOrderQuantity);
  if (maxOrder.error) throw new InputError(maxOrder.error);
  return { name, description: body.description?.trim() || null, currencyCode, orderingDeadline: orderingDeadline?.toISOString() || null, pickupNotes: body.pickupNotes?.trim() || null, paymentNotes: body.paymentNotes?.trim() || null, maxOrder };
}

async function authenticate(request) {
  const identity = await getLineIdentity(request);
  const db = getDb();
  await db.query(
    `insert into line_users (line_user_id, display_name, picture_url, updated_at) values ($1, $2, $3, now())
     on conflict (line_user_id) do update set display_name = excluded.display_name, picture_url = excluded.picture_url, updated_at = now()`,
    [identity.sub, identity.name || "LINE User", identity.picture || null],
  );
  return { identity, db };
}

async function memberRole(db, tenantId, lineUserId) {
  if (!UUID.test(String(tenantId))) throw new ForbiddenError("You don't have access to this order room.");
  const { rows } = await db.query("select role from tenant_members where tenant_id = $1 and line_user_id = $2", [tenantId, lineUserId]);
  if (!rows.length) throw new ForbiddenError("You don't have access to this order room.");
  return rows[0].role;
}

async function canModifyOrder(db, tenantId, orderId, lineUserId) {
  const role = await memberRole(db, tenantId, lineUserId);
  if (role === "owner") return true;
  if (!UUID.test(String(orderId))) return false;
  const { rows } = await db.query("select ordered_by_line_user_id from tenant_orders where id = $1 and tenant_id = $2", [orderId, tenantId]);
  return rows[0]?.ordered_by_line_user_id === lineUserId;
}

async function tenantState(db, lineUserId) {
  const { rows } = await db.query(
    `select m.role, t.id, t.name, t.description, t.currency_code, t.ordering_deadline, t.max_order_quantity, t.pickup_notes, t.payment_notes,
            t.owner_line_user_id, t.menu_image_updated_at, t.is_archived, t.archived_at, t.updated_at,
            coalesce((select json_agg(o order by o.created_at) from (
              select id, menu, quantity, price, notes, ordered_by_name, ordered_by_line_user_id, is_paid, created_at from tenant_orders where tenant_id = t.id) o), '[]') as orders,
            coalesce((select json_agg(a order by a.archived_at desc) from (
              select id, orders, total_items, total_amount, currency_code, max_order_quantity, archived_at from tenant_archives where tenant_id = t.id) a), '[]') as archives
       from tenant_members m join tenants t on t.id = m.tenant_id
      where m.line_user_id = $1
      order by t.created_at`,
    [lineUserId],
  );
  return rows.map(({ menu_image_updated_at: menuUpdatedAt, ...tenant }) => ({ ...tenant, menuImageUrl: menuUpdatedAt ? signedMenuImageUrl(tenant.id, menuUpdatedAt) : null }));
}

// Moves a closed room's active orders into one History record. Run inside a transaction. Returns how many orders were moved.
async function snapshotOrders(client, tenant, archivedBy) {
  const { rows: orders } = await client.query("select id, menu, quantity, price::float8 as price, notes, ordered_by_name, created_at from tenant_orders where tenant_id = $1 order by created_at", [tenant.id]);
  if (!orders.length) return 0;
  const totalItems = orders.reduce((total, order) => total + Number(order.quantity), 0);
  const totalAmount = orders.reduce((total, order) => total + Number(order.quantity) * Number(order.price), 0);
  await client.query(
    "insert into tenant_archives (tenant_id, orders, total_items, total_amount, currency_code, max_order_quantity, archived_by_line_user_id) values ($1, $2::jsonb, $3, $4, $5, $6, $7)",
    [tenant.id, JSON.stringify(orders), totalItems, totalAmount, tenant.currency_code || "TWD", tenant.max_order_quantity ?? null, archivedBy],
  );
  await client.query("delete from tenant_orders where id = any($1::uuid[])", [orders.map((order) => order.id)]);
  return orders.length;
}

// Closes the viewer's rooms whose deadline passed over a day ago. Close + snapshot run in one transaction,
// and the row lock from the conditional update stops concurrent page loads from archiving twice.
async function autoArchiveExpired(lineUserId) {
  try {
    await transaction(async (client) => {
      const { rows: claimed } = await client.query(
        `update tenants set is_archived = true, archived_at = now(), updated_at = now()
          where id in (select tenant_id from tenant_members where line_user_id = $1) and not is_archived and ordering_deadline < $2
          returning id, currency_code, max_order_quantity, owner_line_user_id`,
        [lineUserId, new Date(Date.now() - AUTO_ARCHIVE_AFTER_MS).toISOString()],
      );
      for (const tenant of claimed) await snapshotOrders(client, tenant, tenant.owner_line_user_id);
    });
  } catch (error) {
    // Rolled back, so the next load retries; a failed sweep must not block the page.
    console.error("Auto-archive failed", error);
  }
}

async function storeMenuImage(db, tenantId, image) {
  const match = /^data:(image\/(?:webp|jpeg|png));base64,([a-z0-9+/=]+)$/i.exec(image || "");
  if (!match) throw new InputError("Choose a JPG, PNG or WebP image.");
  const file = Buffer.from(match[2], "base64");
  if (!file.length || file.length > 1_500_000) throw new InputError("This image is still larger than 1.5 MB. Choose a smaller image.");
  await db.query(
    `insert into tenant_menu_images (tenant_id, content_type, data, updated_at) values ($1, $2, $3, now())
     on conflict (tenant_id) do update set content_type = excluded.content_type, data = excluded.data, updated_at = now()`,
    [tenantId, match[1].toLowerCase(), file],
  );
  await db.query("update tenants set menu_image_updated_at = now(), updated_at = now() where id = $1", [tenantId]);
}

// Uploads one room that was created offline on the user's device. One transaction: all or nothing.
async function importOfflineTenant(identity, source) {
  const name = source?.name?.trim();
  if (!name) throw new InputError("Merchant name is required.");
  const currencyCode = CURRENCIES.includes(source.currency_code) ? source.currency_code : "TWD";
  const deadline = source.ordering_deadline ? new Date(source.ordering_deadline) : null;
  const maxOrder = Number.isInteger(source.max_order_quantity) && source.max_order_quantity >= 1 ? source.max_order_quantity : null;
  const orders = (Array.isArray(source.orders) ? source.orders : []).map((order) => ({ menu: String(order.menu || "").trim(), quantity: Number(order.quantity), price: Math.max(0, Number(order.price) || 0), notes: order.notes?.trim() || null, is_paid: !!order.is_paid }));
  if (orders.some((order) => !order.menu || !Number.isInteger(order.quantity) || order.quantity < 1)) throw new InputError("An offline order is invalid.");
  const archives = Array.isArray(source.archives) ? source.archives : [];
  const ordererName = identity.name || "LINE User";

  return transaction(async (client) => {
    const { rows: [tenant] } = await client.query(
      `insert into tenants (name, description, currency_code, ordering_deadline, max_order_quantity, pickup_notes, payment_notes, owner_line_user_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [name, source.description?.trim() || null, currencyCode, deadline && !Number.isNaN(deadline.valueOf()) ? deadline.toISOString() : null, maxOrder, source.pickup_notes?.trim() || null, source.payment_notes?.trim() || null, identity.sub],
    );
    await client.query("insert into tenant_members (tenant_id, line_user_id, role) values ($1, $2, 'owner')", [tenant.id, identity.sub]);
    for (const order of orders) {
      await client.query(
        "insert into tenant_orders (tenant_id, menu, quantity, price, notes, is_paid, ordered_by_line_user_id, ordered_by_name) values ($1, $2, $3, $4, $5, $6, $7, $8)",
        [tenant.id, order.menu, order.quantity, order.price, order.notes, order.is_paid, identity.sub, ordererName],
      );
    }
    for (const archive of archives) {
      const archivedAt = archive.archived_at && !Number.isNaN(new Date(archive.archived_at).valueOf()) ? new Date(archive.archived_at).toISOString() : new Date().toISOString();
      await client.query(
        "insert into tenant_archives (tenant_id, orders, total_items, total_amount, currency_code, max_order_quantity, archived_at, archived_by_line_user_id) values ($1, $2::jsonb, $3, $4, $5, $6, $7, $8)",
        [tenant.id, JSON.stringify((archive.orders || []).map((order) => ({ ...order, ordered_by_name: ordererName }))), Number(archive.total_items) || 0, Number(archive.total_amount) || 0, CURRENCIES.includes(archive.currency_code) ? archive.currency_code : currencyCode, Number.isInteger(archive.max_order_quantity) ? archive.max_order_quantity : null, archivedAt, identity.sub],
      );
    }
    // Close after the orders are in, so the closed-room rule does not block the import.
    if (source.is_archived) {
      const archivedAt = [source.archived_at, archives[0]?.archived_at].find((value) => value && !Number.isNaN(new Date(value).valueOf())) || new Date().toISOString();
      await client.query("update tenants set is_archived = true, archived_at = $2 where id = $1", [tenant.id, new Date(archivedAt).toISOString()]);
    }
    if (source.menuImageUrl?.startsWith("data:")) await storeMenuImage(client, tenant.id, source.menuImageUrl);
    return tenant;
  });
}

export default async function handler(request, response) {
  try {
    const { identity, db } = await authenticate(request);
    if (request.method === "GET") {
      await autoArchiveExpired(identity.sub);
      return json(response, 200, { tenants: await tenantState(db, identity.sub), viewerId: identity.sub });
    }
    if (request.method !== "POST") return json(response, 405, { error: "Method not allowed" });

    const { action } = request.body || {};
    if (action === "tenant.create") {
      const details = parseTenantDetails(request.body);
      const tenant = await transaction(async (client) => {
        const { rows: [created] } = await client.query(
          `insert into tenants (name, description, currency_code, ordering_deadline, max_order_quantity, pickup_notes, payment_notes, owner_line_user_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
          [details.name, details.description, details.currencyCode, details.orderingDeadline, details.maxOrder.skip ? null : details.maxOrder.value, details.pickupNotes, details.paymentNotes, identity.sub],
        );
        await client.query("insert into tenant_members (tenant_id, line_user_id, role) values ($1, $2, 'owner')", [created.id, identity.sub]);
        return created;
      });
      return json(response, 201, { tenant });
    }

    if (action === "tenant.rename") {
      const details = parseTenantDetails(request.body);
      const { tenantId } = request.body;
      if (await memberRole(db, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can edit this order room." });
      try {
        await db.query(
          `update tenants set name = $2, description = $3, currency_code = $4, ordering_deadline = $5, pickup_notes = $6, payment_notes = $7,
                  max_order_quantity = case when $8 then max_order_quantity else $9::integer end, updated_at = now()
            where id = $1`,
          [tenantId, details.name, details.description, details.currencyCode, details.orderingDeadline, details.pickupNotes, details.paymentNotes, !!details.maxOrder.skip, details.maxOrder.skip ? null : details.maxOrder.value],
        );
      } catch (error) {
        if (error.message === "MAX_BELOW_CURRENT") return json(response, 409, { error: `Maximum order cannot be lower than the ${errorDetails(error).used} items already ordered.`, code: "MAX_BELOW_CURRENT" });
        throw error;
      }
      return json(response, 200, { ok: true });
    }

    if (action === "tenant.delete") {
      const { tenantId } = request.body;
      if (await memberRole(db, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can delete this order room." });
      // Orders, members, invites, archives and the menu image are removed by ON DELETE CASCADE.
      const { rowCount } = await db.query("delete from tenants where id = $1", [tenantId]);
      if (!rowCount) return json(response, 404, { error: "Order room not found." });
      return json(response, 200, { ok: true });
    }

    if (action === "menu.upload") {
      const { tenantId, image } = request.body;
      if (await memberRole(db, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can change the menu image." });
      await storeMenuImage(db, tenantId, image);
      return json(response, 200, { ok: true });
    }

    if (action === "order.save") {
      const { tenantId, order = {} } = request.body;
      await memberRole(db, tenantId, identity.sub);
      const { rows: [tenant] } = await db.query(`select ${ROOM_FIELDS} from tenants where id = $1`, [tenantId]);
      if (!tenant) return json(response, 404, { error: "Order room not found." });
      if (tenant.is_archived) return json(response, 400, { error: "This order room is closed." });
      if (tenant.ordering_deadline && new Date(tenant.ordering_deadline) <= new Date()) return json(response, 400, { error: "The order deadline has passed." });
      if (order.id && !(await canModifyOrder(db, tenantId, order.id, identity.sub))) return json(response, 403, { error: "You can only edit your own order." });
      const quantity = Number(order.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) return json(response, 400, { error: "Quantity must be a whole number of at least 1." });
      const fields = [order.menu?.trim(), quantity, Math.max(0, Number(order.price) || 0), order.notes?.trim() || null];
      if (!fields[0]) return json(response, 400, { error: "Menu is required." });
      let saved;
      try {
        // Editing keeps the original orderer, so an owner fixing a member's order does not take it over.
        if (order.id) ({ rows: [saved] } = await db.query(`update tenant_orders set menu = $1, quantity = $2, price = $3, notes = $4 where id = $5 and tenant_id = $6 returning ${ORDER_FIELDS}`, [...fields, order.id, tenantId]));
        else ({ rows: [saved] } = await db.query(`insert into tenant_orders (menu, quantity, price, notes, tenant_id, ordered_by_line_user_id, ordered_by_name) values ($1, $2, $3, $4, $5, $6, $7) returning ${ORDER_FIELDS}`, [...fields, tenantId, identity.sub, identity.name || "LINE User"]));
      } catch (error) {
        if (error.message === "MAX_ORDER_REACHED") {
          const { remaining = 0 } = errorDetails(error);
          return json(response, 409, { error: remaining > 0 ? `Only ${remaining} left in this order room.` : "This order room is sold out.", code: "MAX_ORDER_REACHED", remaining });
        }
        if (error.message === "ROOM_CLOSED") return json(response, 400, { error: "This order room is closed." });
        throw error;
      }
      // The invoice goes to the person who ordered, also when the owner edited it for them.
      if (saved) {
        await notify(db, {
          kind: order.id ? "invoice_updated" : "invoice", tenantId, orderId: saved.id, to: saved.ordered_by_line_user_id,
          message: invoiceMessage(tenant, saved, { updated: Boolean(order.id) }),
        });
      }
      return json(response, 200, { ok: true });
    }

    if (action === "order.pay") {
      const { tenantId, orderId, isPaid } = request.body;
      if (!UUID.test(String(tenantId)) || !UUID.test(String(orderId))) return json(response, 404, { error: "Order not found." });
      const { rows: [order] } = await db.query(`select ${ORDER_FIELDS} from tenant_orders where id = $1 and tenant_id = $2`, [orderId, tenantId]);
      if (!order) return json(response, 404, { error: "Order not found." });
      if (order.ordered_by_line_user_id !== identity.sub) return json(response, 403, { error: "You can only mark your own order as paid." });
      await db.query("update tenant_orders set is_paid = $3 where id = $1 and tenant_id = $2", [orderId, tenantId, !!isPaid]);
      // Only unpaid → paid sends messages; Undo stays silent.
      if (isPaid && !order.is_paid) {
        const { rows: [tenant] } = await db.query(`select ${ROOM_FIELDS} from tenants where id = $1`, [tenantId]);
        if (tenant) {
          await notify(db, { kind: "payment_receipt", tenantId, orderId, to: identity.sub, message: receiptMessage(tenant, order) });
          if (tenant.owner_line_user_id !== identity.sub) {
            await notify(db, { kind: "payment_owner", tenantId, orderId, to: tenant.owner_line_user_id, message: ownerPaidMessage(tenant, order) });
          }
        }
      }
      return json(response, 200, { ok: true });
    }

    if (action === "order.remind") {
      const { tenantId } = request.body;
      if (await memberRole(db, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can send payment reminders." });
      const { rows: [tenant] } = await db.query(`select ${ROOM_FIELDS} from tenants where id = $1`, [tenantId]);
      if (!tenant) return json(response, 404, { error: "Order room not found." });
      if (tenant.is_archived) return json(response, 400, { error: "This order room is closed." });
      // Only reminders that reached someone count, so a round that failed (no token, quota used up) can be retried.
      const { rows: recent } = await db.query(
        `select 1 from line_notifications where tenant_id = $1 and kind = 'reminder' and status = 'sent' and created_at > now() - interval '${REMINDER_COOLDOWN}' limit 1`,
        [tenantId],
      );
      if (recent.length) return json(response, 429, { error: "You already sent a reminder in the last hour." });
      const { rows: unpaid } = await db.query(
        `select ${ORDER_FIELDS} from tenant_orders where tenant_id = $1 and not is_paid and ordered_by_line_user_id <> $2 order by created_at`,
        [tenantId, identity.sub],
      );
      if (!unpaid.length) return json(response, 400, { error: "Everyone has paid." });
      // One message per person, listing all of their unpaid orders.
      const byPerson = new Map();
      for (const order of unpaid) byPerson.set(order.ordered_by_line_user_id, [...(byPerson.get(order.ordered_by_line_user_id) || []), order]);
      const results = await Promise.all([...byPerson].map(([to, orders]) => notify(db, { kind: "reminder", tenantId, to, message: reminderMessage(tenant, orders) })));
      return json(response, 200, { sent: results.filter((result) => result.status === "sent").length, failed: results.filter((result) => result.status !== "sent").length });
    }

    if (action === "profile.friendship") {
      await db.query("update line_users set is_oa_friend = $2, updated_at = now() where line_user_id = $1", [identity.sub, Boolean(request.body.isFriend)]);
      return json(response, 200, { ok: true });
    }

    if (action === "order.delete") {
      const { tenantId, orderId } = request.body;
      if (!(await canModifyOrder(db, tenantId, orderId, identity.sub))) return json(response, 403, { error: "You can only delete your own order." });
      await db.query("delete from tenant_orders where id = $1 and tenant_id = $2", [orderId, tenantId]);
      return json(response, 200, { ok: true });
    }

    if (action === "order.archive") {
      const { tenantId } = request.body;
      if (await memberRole(db, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can close this order room." });
      // One transaction: the room is locked and closed first, so no order can slip in between the snapshot and the delete.
      const result = await transaction(async (client) => {
        const { rows: [tenant] } = await client.query("select id, currency_code, max_order_quantity, is_archived from tenants where id = $1 for update", [tenantId]);
        if (!tenant) return { status: 404, error: "Order room not found." };
        const { rows: [{ count }] } = await client.query("select count(*)::int as count from tenant_orders where tenant_id = $1", [tenantId]);
        if (!count) return { status: 400, error: "There are no orders to close." };
        if (!tenant.is_archived) await client.query("update tenants set is_archived = true, archived_at = now(), updated_at = now() where id = $1", [tenantId]);
        await snapshotOrders(client, tenant, identity.sub);
        return null;
      });
      if (result) return json(response, result.status, { error: result.error });
      return json(response, 200, { ok: true });
    }

    if (action === "invite.create") {
      if (await memberRole(db, request.body.tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can invite friends." });
      const token = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await db.query("insert into tenant_invites (token, tenant_id, created_by_line_user_id, expires_at) values ($1, $2, $3, $4)", [token, request.body.tenantId, identity.sub, expiresAt]);
      return json(response, 201, { token, expiresAt });
    }

    if (action === "invite.accept") {
      const token = String(request.body.token || "");
      const { rows: [invite] } = UUID.test(token) ? await db.query("select tenant_id, expires_at from tenant_invites where token = $1", [token]) : { rows: [] };
      if (!invite || new Date(invite.expires_at) < new Date()) return json(response, 404, { error: "This invitation is invalid or has expired." });
      await db.query("insert into tenant_members (tenant_id, line_user_id, role) values ($1, $2, 'member') on conflict (tenant_id, line_user_id) do nothing", [invite.tenant_id, identity.sub]);
      return json(response, 200, { ok: true });
    }

    if (action === "offline.import") {
      const tenant = await importOfflineTenant(identity, request.body.tenant);
      return json(response, 201, { tenantId: tenant.id });
    }
    return json(response, 400, { error: "Unknown action." });
  } catch (error) {
    if (error instanceof InputError) return json(response, 400, { error: error.message });
    if (error instanceof ForbiddenError) return json(response, 403, { error: error.message });
    if (error instanceof LineAuthError) return json(response, 401, { error: error.message, code: "LINE_AUTH", reason: error.reason });
    console.error("API error", error);
    return json(response, 500, { error: error.message || "Server error. Try again." });
  }
}
