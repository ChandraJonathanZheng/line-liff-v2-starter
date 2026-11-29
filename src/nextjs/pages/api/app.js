import { getLineIdentity } from "../../lib/server/line";
import { getSupabaseAdmin } from "../../lib/server/supabase";

// A compressed 1.5 MB WebP becomes roughly 2 MB when encoded as Base64 in JSON.
export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };

const json = (response, status, body) => response.status(status).json(body);

// undefined → leave unchanged, ""/null → unlimited, otherwise a whole number ≥ 1.
function parseMaxOrder(value) {
  if (value === undefined) return { skip: true };
  if (value === null || value === "") return { value: null };
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) return { error: "Maximum order must be a whole number of at least 1." };
  return { value: number };
}

const errorDetails = (error) => { try { return JSON.parse(error?.details || "{}"); } catch { return {}; } };

async function authenticate(request) {
  const identity = await getLineIdentity(request);
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("line_users").upsert({
    line_user_id: identity.sub,
    display_name: identity.name || "LINE User",
    picture_url: identity.picture || null,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  return { identity, supabase };
}

async function memberRole(supabase, tenantId, lineUserId) {
  const { data, error } = await supabase.from("tenant_members").select("role").eq("tenant_id", tenantId).eq("line_user_id", lineUserId).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("You do not have access to this tenant.");
  return data.role;
}

async function canModifyOrder(supabase, tenantId, orderId, lineUserId) {
  const role = await memberRole(supabase, tenantId, lineUserId);
  if (role === "owner") return true;
  const { data, error } = await supabase.from("tenant_orders").select("ordered_by_line_user_id").eq("id", orderId).eq("tenant_id", tenantId).maybeSingle();
  if (error) throw error;
  return data?.ordered_by_line_user_id === lineUserId;
}

async function tenantState(supabase, lineUserId) {
  const { data, error } = await supabase
    .from("tenant_members")
    .select("role, tenant:tenants(id, name, description, currency_code, ordering_deadline, max_order_quantity, pickup_notes, payment_notes, owner_line_user_id, menu_image_path, is_archived, archived_at, updated_at, tenant_orders(id, menu, quantity, price, notes, ordered_by_name, ordered_by_line_user_id, is_paid, created_at), tenant_archives(id, orders, total_items, total_amount, currency_code, max_order_quantity, archived_at))")
    .eq("line_user_id", lineUserId)
    .order("created_at", { referencedTable: "tenants", ascending: true });
  if (error) throw error;
  return Promise.all((data || []).map(async ({ role, tenant }) => {
    let menuImageUrl = null;
    if (tenant.menu_image_path) {
      const { data: signedImage } = await supabase.storage.from("tenant-menu-images").createSignedUrl(tenant.menu_image_path, 60 * 60);
      menuImageUrl = signedImage?.signedUrl || null;
    }
    return { ...tenant, role, menuImageUrl, orders: tenant.tenant_orders || [], archives: tenant.tenant_archives || [] };
  }));
}

const CURRENCIES = ["TWD", "USD", "IDR", "SGD", "JPY"];
class InputError extends Error {}

// Rooms close themselves once their ordering deadline is more than this far in the past.
const AUTO_ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000;

// Moves a closed room's active orders into one History record. Returns how many orders were moved.
async function snapshotOrders(supabase, tenant, archivedBy) {
  const { data: orders, error: orderError } = await supabase.from("tenant_orders").select("id, menu, quantity, price, notes, ordered_by_name, created_at").eq("tenant_id", tenant.id).order("created_at");
  if (orderError) throw orderError;
  if (!orders.length) return 0;
  const totalItems = orders.reduce((total, order) => total + Number(order.quantity), 0);
  const totalAmount = orders.reduce((total, order) => total + Number(order.quantity) * Number(order.price), 0);
  const { error: archiveError } = await supabase.from("tenant_archives").insert({ tenant_id: tenant.id, orders, total_items: totalItems, total_amount: totalAmount, currency_code: tenant.currency_code || "TWD", max_order_quantity: tenant.max_order_quantity ?? null, archived_by_line_user_id: archivedBy });
  if (archiveError) throw Object.assign(archiveError, { beforeSnapshot: true });
  const { error: deleteError } = await supabase.from("tenant_orders").delete().in("id", orders.map((order) => order.id));
  if (deleteError) throw deleteError;
  return orders.length;
}

// Closes the viewer's rooms whose deadline passed over a day ago. The conditional update is the claim:
// only the request that flips is_archived takes the snapshot, so concurrent page loads cannot archive twice.
async function autoArchiveExpired(supabase, lineUserId) {
  const { data: memberships, error } = await supabase.from("tenant_members").select("tenant_id").eq("line_user_id", lineUserId);
  if (error) throw error;
  if (!memberships?.length) return;
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - AUTO_ARCHIVE_AFTER_MS).toISOString();
  const { data: claimed, error: claimError } = await supabase.from("tenants")
    .update({ is_archived: true, archived_at: now, updated_at: now })
    .in("id", memberships.map((membership) => membership.tenant_id))
    .eq("is_archived", false)
    .lt("ordering_deadline", cutoff)
    .select("id, currency_code, max_order_quantity, owner_line_user_id");
  if (claimError) throw claimError;
  for (const tenant of claimed || []) {
    try {
      await snapshotOrders(supabase, tenant, tenant.owner_line_user_id);
    } catch (snapshotError) {
      // Reopen so the next load retries; a failed sweep must not block the page.
      if (snapshotError.beforeSnapshot) await supabase.from("tenants").update({ is_archived: false, archived_at: null }).eq("id", tenant.id);
      console.error("Auto-archive failed", tenant.id, snapshotError);
    }
  }
}

async function storeMenuImage(supabase, tenantId, image) {
  const match = /^data:(image\/(?:webp|jpeg|png));base64,([a-z0-9+/=]+)$/i.exec(image || "");
  if (!match) throw new InputError("Please choose a valid JPG, PNG, or WebP image.");
  const file = Buffer.from(match[2], "base64");
  if (!file.length || file.length > 1_500_000) throw new InputError("Compressed image must be smaller than 1.5 MB.");
  const extension = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" }[match[1].toLowerCase()];
  const path = `${tenantId}/menu.${extension}`;
  const { error: uploadError } = await supabase.storage.from("tenant-menu-images").upload(path, file, { contentType: match[1].toLowerCase(), upsert: true, cacheControl: "3600" });
  if (uploadError) throw uploadError;
  const { error } = await supabase.from("tenants").update({ menu_image_path: path, updated_at: new Date().toISOString() }).eq("id", tenantId);
  if (error) throw error;
}

// Uploads one room that was created offline on the user's device. All-or-nothing: on failure the new room is removed again.
async function importOfflineTenant(supabase, identity, source) {
  const name = source?.name?.trim();
  if (!name) throw new InputError("Tenant name is required.");
  const currencyCode = CURRENCIES.includes(source.currency_code) ? source.currency_code : "TWD";
  const deadline = source.ordering_deadline ? new Date(source.ordering_deadline) : null;
  const maxOrder = Number.isInteger(source.max_order_quantity) && source.max_order_quantity >= 1 ? source.max_order_quantity : null;
  const orders = (Array.isArray(source.orders) ? source.orders : []).map((order) => ({ menu: String(order.menu || "").trim(), quantity: Number(order.quantity), price: Math.max(0, Number(order.price) || 0), notes: order.notes?.trim() || null, is_paid: !!order.is_paid }));
  if (orders.some((order) => !order.menu || !Number.isInteger(order.quantity) || order.quantity < 1)) throw new InputError("An offline order is invalid.");
  const archives = Array.isArray(source.archives) ? source.archives : [];
  const isArchived = !!source.is_archived;

  const { data: tenant, error } = await supabase.from("tenants").insert({ name, description: source.description?.trim() || null, currency_code: currencyCode, ordering_deadline: deadline && !Number.isNaN(deadline.valueOf()) ? deadline.toISOString() : null, max_order_quantity: maxOrder, pickup_notes: source.pickup_notes?.trim() || null, payment_notes: source.payment_notes?.trim() || null, owner_line_user_id: identity.sub }).select().single();
  if (error) throw error;
  try {
    const { error: memberError } = await supabase.from("tenant_members").insert({ tenant_id: tenant.id, line_user_id: identity.sub, role: "owner" });
    if (memberError) throw memberError;
    if (orders.length) {
      const { error: orderError } = await supabase.from("tenant_orders").insert(orders.map((order) => ({ ...order, tenant_id: tenant.id, ordered_by_line_user_id: identity.sub, ordered_by_name: identity.name || "LINE User" })));
      if (orderError) throw orderError;
    }
    if (archives.length) {
      const rows = archives.map((archive) => ({ tenant_id: tenant.id, orders: (archive.orders || []).map((order) => ({ ...order, ordered_by_name: identity.name || "LINE User" })), total_items: Number(archive.total_items) || 0, total_amount: Number(archive.total_amount) || 0, currency_code: CURRENCIES.includes(archive.currency_code) ? archive.currency_code : currencyCode, max_order_quantity: archive.max_order_quantity ?? null, archived_at: archive.archived_at || new Date().toISOString(), archived_by_line_user_id: identity.sub }));
      const { error: archiveError } = await supabase.from("tenant_archives").insert(rows);
      if (archiveError) throw archiveError;
    }
    // Close after the orders are in, so the closed-room rule does not block the import.
    if (isArchived) {
      const archivedAt = [source.archived_at, archives[0]?.archived_at].find((value) => value && !Number.isNaN(new Date(value).valueOf())) || new Date().toISOString();
      const { error: closeError } = await supabase.from("tenants").update({ is_archived: true, archived_at: new Date(archivedAt).toISOString() }).eq("id", tenant.id);
      if (closeError) throw closeError;
    }
    if (source.menuImageUrl?.startsWith("data:")) await storeMenuImage(supabase, tenant.id, source.menuImageUrl);
    return tenant;
  } catch (importError) {
    await supabase.from("tenants").delete().eq("id", tenant.id);
    throw importError;
  }
}

export default async function handler(request, response) {
  try {
    const { identity, supabase } = await authenticate(request);
    if (request.method === "GET") {
      await autoArchiveExpired(supabase, identity.sub);
      return json(response, 200, { tenants: await tenantState(supabase, identity.sub), viewerId: identity.sub });
    }
    if (request.method !== "POST") return json(response, 405, { error: "Method not allowed" });

    const { action } = request.body || {};
    if (action === "tenant.create") {
      const name = request.body.name?.trim();
      const description = request.body.description?.trim() || null;
      const orderingDeadline = request.body.orderingDeadline ? new Date(request.body.orderingDeadline) : null;
      const currencyCode = request.body.currencyCode || "TWD";
      if (!name) return json(response, 400, { error: "Tenant name is required." });
      if (!["TWD", "USD", "IDR", "SGD", "JPY"].includes(currencyCode)) return json(response, 400, { error: "Currency is invalid." });
      if (orderingDeadline && Number.isNaN(orderingDeadline.valueOf())) return json(response, 400, { error: "Ordering deadline is invalid." });
      const maxOrder = parseMaxOrder(request.body.maxOrderQuantity);
      if (maxOrder.error) return json(response, 400, { error: maxOrder.error });
      const { data: tenant, error } = await supabase.from("tenants").insert({ name, description, currency_code: currencyCode, ordering_deadline: orderingDeadline?.toISOString() || null, max_order_quantity: maxOrder.skip ? null : maxOrder.value, pickup_notes: request.body.pickupNotes?.trim() || null, payment_notes: request.body.paymentNotes?.trim() || null, owner_line_user_id: identity.sub }).select().single();
      if (error) throw error;
      const { error: memberError } = await supabase.from("tenant_members").insert({ tenant_id: tenant.id, line_user_id: identity.sub, role: "owner" });
      if (memberError) throw memberError;
      return json(response, 201, { tenant });
    }

    if (action === "tenant.rename") {
      const name = request.body.name?.trim();
      const description = request.body.description?.trim() || null;
      const orderingDeadline = request.body.orderingDeadline ? new Date(request.body.orderingDeadline) : null;
      const currencyCode = request.body.currencyCode || "TWD";
      if (!name) return json(response, 400, { error: "Tenant name is required." });
      if (!["TWD", "USD", "IDR", "SGD", "JPY"].includes(currencyCode)) return json(response, 400, { error: "Currency is invalid." });
      if (orderingDeadline && Number.isNaN(orderingDeadline.valueOf())) return json(response, 400, { error: "Ordering deadline is invalid." });
      const maxOrder = parseMaxOrder(request.body.maxOrderQuantity);
      if (maxOrder.error) return json(response, 400, { error: maxOrder.error });
      if (await memberRole(supabase, request.body.tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can rename this tenant." });
      const updates = { name, description, currency_code: currencyCode, ordering_deadline: orderingDeadline?.toISOString() || null, pickup_notes: request.body.pickupNotes?.trim() || null, payment_notes: request.body.paymentNotes?.trim() || null, updated_at: new Date().toISOString() };
      if (!maxOrder.skip) updates.max_order_quantity = maxOrder.value;
      const { error } = await supabase.from("tenants").update(updates).eq("id", request.body.tenantId);
      if (error?.message === "MAX_BELOW_CURRENT") return json(response, 409, { error: `Maximum order cannot be lower than the ${errorDetails(error).used} items already ordered.`, code: "MAX_BELOW_CURRENT" });
      if (error) throw error;
      return json(response, 200, { ok: true });
    }

    if (action === "tenant.delete") {
      const { tenantId } = request.body;
      if (await memberRole(supabase, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can delete this tenant." });
      const { data: tenant, error: tenantLookupError } = await supabase.from("tenants").select("menu_image_path").eq("id", tenantId).maybeSingle();
      if (tenantLookupError) throw tenantLookupError;
      if (!tenant) return json(response, 404, { error: "Tenant not found." });
      if (tenant.menu_image_path) {
        const { error: imageError } = await supabase.storage.from("tenant-menu-images").remove([tenant.menu_image_path]);
        if (imageError) throw imageError;
      }
      const { error } = await supabase.from("tenants").delete().eq("id", tenantId);
      if (error) throw error;
      return json(response, 200, { ok: true });
    }

    if (action === "menu.upload") {
      const { tenantId, image } = request.body;
      if (await memberRole(supabase, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can change the menu image." });
      await storeMenuImage(supabase, tenantId, image);
      return json(response, 200, { ok: true });
    }

    if (action === "order.save") {
      const { tenantId, order } = request.body;
      await memberRole(supabase, tenantId, identity.sub);
      const { data: tenant, error: tenantError } = await supabase.from("tenants").select("ordering_deadline, is_archived").eq("id", tenantId).maybeSingle();
      if (tenantError) throw tenantError;
      if (!tenant) return json(response, 404, { error: "Tenant not found." });
      if (tenant.is_archived) return json(response, 400, { error: "This order room is closed." });
      if (tenant.ordering_deadline && new Date(tenant.ordering_deadline) <= new Date()) return json(response, 400, { error: "The ordering deadline has passed." });
      if (order.id && !(await canModifyOrder(supabase, tenantId, order.id, identity.sub))) return json(response, 403, { error: "You can edit only your own order." });
      const quantity = Number(order.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) return json(response, 400, { error: "Quantity must be a whole number of at least 1." });
      const fields = { menu: order.menu?.trim(), quantity, price: Math.max(0, Number(order.price) || 0), notes: order.notes?.trim() || null };
      if (!fields.menu) return json(response, 400, { error: "Menu is required." });
      // Editing keeps the original orderer, so an owner fixing a member's order does not take it over.
      const query = order.id
        ? supabase.from("tenant_orders").update(fields).eq("id", order.id).eq("tenant_id", tenantId)
        : supabase.from("tenant_orders").insert({ ...fields, tenant_id: tenantId, ordered_by_line_user_id: identity.sub, ordered_by_name: identity.name || "LINE User" });
      const { error } = await query;
      if (error?.message === "MAX_ORDER_REACHED") {
        const { remaining = 0 } = errorDetails(error);
        return json(response, 409, { error: remaining > 0 ? `Only ${remaining} left in this room.` : "This room is sold out.", code: "MAX_ORDER_REACHED", remaining });
      }
      if (error?.message === "ROOM_CLOSED") return json(response, 400, { error: "This order room is closed." });
      if (error) throw error;
      return json(response, 200, { ok: true });
    }

    if (action === "order.pay") {
      const { tenantId, orderId, isPaid } = request.body;
      const { data: order, error: orderLookupError } = await supabase.from("tenant_orders").select("ordered_by_line_user_id").eq("id", orderId).eq("tenant_id", tenantId).maybeSingle();
      if (orderLookupError) throw orderLookupError;
      if (!order) return json(response, 404, { error: "Order not found." });
      if (order.ordered_by_line_user_id !== identity.sub) return json(response, 403, { error: "You can update the payment status only for your own order." });
      const { error } = await supabase.from("tenant_orders").update({ is_paid: !!isPaid }).eq("id", orderId).eq("tenant_id", tenantId);
      if (error) throw error;
      return json(response, 200, { ok: true });
    }

    if (action === "order.delete") {
      if (!(await canModifyOrder(supabase, request.body.tenantId, request.body.orderId, identity.sub))) return json(response, 403, { error: "You can delete only your own order." });
      const { error } = await supabase.from("tenant_orders").delete().eq("id", request.body.orderId).eq("tenant_id", request.body.tenantId);
      if (error) throw error;
      return json(response, 200, { ok: true });
    }

    if (action === "order.archive") {
      const { tenantId } = request.body;
      if (await memberRole(supabase, tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can finish this order." });
      const { data: tenant, error: tenantError } = await supabase.from("tenants").select("currency_code, max_order_quantity, is_archived").eq("id", tenantId).maybeSingle();
      if (tenantError) throw tenantError;
      if (!tenant) return json(response, 404, { error: "Tenant not found." });
      const { count, error: countError } = await supabase.from("tenant_orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
      if (countError) throw countError;
      if (!count) return json(response, 400, { error: "There are no active orders to archive." });
      // Close the room first so no order can slip in between the snapshot and the delete.
      if (!tenant.is_archived) {
        const now = new Date().toISOString();
        const { error: closeError } = await supabase.from("tenants").update({ is_archived: true, archived_at: now, updated_at: now }).eq("id", tenantId);
        if (closeError) throw closeError;
      }
      try {
        await snapshotOrders(supabase, { ...tenant, id: tenantId }, identity.sub);
      } catch (snapshotError) {
        if (snapshotError.beforeSnapshot && !tenant.is_archived) await supabase.from("tenants").update({ is_archived: false, archived_at: null }).eq("id", tenantId);
        throw snapshotError;
      }
      return json(response, 200, { ok: true });
    }

    if (action === "invite.create") {
      if (await memberRole(supabase, request.body.tenantId, identity.sub) !== "owner") return json(response, 403, { error: "Only the owner can invite friends." });
      const token = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const { error } = await supabase.from("tenant_invites").insert({ token, tenant_id: request.body.tenantId, created_by_line_user_id: identity.sub, expires_at: expiresAt });
      if (error) throw error;
      return json(response, 201, { token, expiresAt });
    }

    if (action === "invite.accept") {
      const { data: invite, error } = await supabase.from("tenant_invites").select("tenant_id, expires_at").eq("token", request.body.token).maybeSingle();
      if (error) throw error;
      if (!invite || new Date(invite.expires_at) < new Date()) return json(response, 404, { error: "This invitation is invalid or has expired." });
      const { error: joinError } = await supabase.from("tenant_members").upsert({ tenant_id: invite.tenant_id, line_user_id: identity.sub, role: "member" }, { onConflict: "tenant_id,line_user_id", ignoreDuplicates: true });
      if (joinError) throw joinError;
      return json(response, 200, { ok: true });
    }
    if (action === "offline.import") {
      const tenant = await importOfflineTenant(supabase, identity, request.body.tenant);
      return json(response, 201, { tenantId: tenant.id });
    }
    return json(response, 400, { error: "Unknown action." });
  } catch (error) {
    if (error instanceof InputError) return json(response, 400, { error: error.message });
    return json(response, 500, { error: error.message || "Unexpected server error." });
  }
}
