// Offline fallback: mirrors /api/app using localStorage when LIFF or Supabase is unavailable.
// Data stays on this device only and is never sent to the server.
const STORAGE_KEY = "orderTogether.offlineData.v1";
export const LOCAL_VIEWER_ID = "local-user";
const CURRENCIES = ["TWD", "USD", "IDR", "SGD", "JPY"];

const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `local-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const read = () => {
  try { return JSON.parse(window.localStorage.getItem(STORAGE_KEY)) || { tenants: [] }; } catch { return { tenants: [] }; }
};
const write = (data) => {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }
  catch { throw new Error("This device's storage is full. Delete a menu image or an old room, then try again."); }
};
const fail = (message) => { throw new Error(message); };
const findTenant = (data, tenantId) => data.tenants.find((tenant) => tenant.id === tenantId) || fail("Order room not found.");
const totalQuantity = (orders) => orders.reduce((total, order) => total + Number(order.quantity || 0), 0);
const AUTO_ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000;

// Same rule as the server: a room closes itself once its deadline is more than a day in the past.
function closeTenant(tenant, archivedAt = new Date().toISOString()) {
  if (tenant.orders?.length) {
    const totalAmount = tenant.orders.reduce((total, order) => total + Number(order.quantity) * Number(order.price), 0);
    tenant.archives = [{ id: newId(), orders: tenant.orders, total_items: totalQuantity(tenant.orders), total_amount: totalAmount, currency_code: tenant.currency_code, max_order_quantity: tenant.max_order_quantity ?? null, archived_at: archivedAt }, ...(tenant.archives || [])];
  }
  tenant.orders = [];
  if (!tenant.is_archived) { tenant.is_archived = true; tenant.archived_at = archivedAt; }
}

function autoArchiveExpired(data) {
  const cutoff = Date.now() - AUTO_ARCHIVE_AFTER_MS;
  const expired = data.tenants.filter((tenant) => !tenant.is_archived && tenant.ordering_deadline && new Date(tenant.ordering_deadline).getTime() < cutoff);
  expired.forEach((tenant) => closeTenant(tenant));
  return expired.length > 0;
}

function parseMaxOrder(value) {
  if (value === undefined) return { skip: true };
  if (value === null || value === "") return { value: null };
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) fail("Maximum order must be a whole number of at least 1.");
  return { value: number };
}

function tenantDetails(body) {
  const name = body.name?.trim();
  const currencyCode = body.currencyCode || "TWD";
  const deadline = body.orderingDeadline ? new Date(body.orderingDeadline) : null;
  if (!name) fail("Merchant name is required.");
  if (!CURRENCIES.includes(currencyCode)) fail("Currency is invalid.");
  if (deadline && Number.isNaN(deadline.valueOf())) fail("Order deadline is invalid.");
  return {
    name,
    description: body.description?.trim() || null,
    currency_code: currencyCode,
    ordering_deadline: deadline?.toISOString() || null,
    pickup_notes: body.pickupNotes?.trim() || null,
    payment_notes: body.paymentNotes?.trim() || null,
  };
}

export async function localApi(method = "GET", body = {}, profileName = "Guest") {
  const data = read();
  if (method === "GET") {
    if (autoArchiveExpired(data)) { try { write(data); } catch { /* still show the closed state this session */ } }
    return { tenants: data.tenants.map((tenant) => ({ ...tenant, role: "owner", orders: tenant.orders || [], archives: tenant.archives || [] })), viewerId: LOCAL_VIEWER_ID, offline: true };
  }
  const { action } = body;

  if (action === "tenant.create") {
    const maxOrder = parseMaxOrder(body.maxOrderQuantity);
    const tenant = { id: newId(), ...tenantDetails(body), max_order_quantity: maxOrder.skip ? null : maxOrder.value, menuImageUrl: null, is_archived: false, owner_line_user_id: LOCAL_VIEWER_ID, created_at: new Date().toISOString(), orders: [], archives: [] };
    data.tenants.push(tenant); write(data);
    return { tenant };
  }

  if (action === "tenant.rename") {
    const tenant = findTenant(data, body.tenantId);
    const maxOrder = parseMaxOrder(body.maxOrderQuantity);
    if (!maxOrder.skip && maxOrder.value != null && maxOrder.value < totalQuantity(tenant.orders)) fail(`Maximum order cannot be lower than the ${totalQuantity(tenant.orders)} items already ordered.`);
    Object.assign(tenant, tenantDetails(body), maxOrder.skip ? {} : { max_order_quantity: maxOrder.value });
    write(data); return { ok: true };
  }

  if (action === "tenant.delete") {
    findTenant(data, body.tenantId);
    data.tenants = data.tenants.filter((tenant) => tenant.id !== body.tenantId);
    write(data); return { ok: true };
  }

  if (action === "menu.upload") {
    const tenant = findTenant(data, body.tenantId);
    if (!/^data:image\/(webp|jpeg|png);base64,/i.test(body.image || "")) fail("Choose a JPG, PNG or WebP image.");
    tenant.menuImageUrl = body.image;
    write(data); return { ok: true };
  }

  if (action === "order.save") {
    const tenant = findTenant(data, body.tenantId);
    const { order } = body;
    if (tenant.is_archived) fail("This order room is closed.");
    if (tenant.ordering_deadline && new Date(tenant.ordering_deadline) <= new Date()) fail("The order deadline has passed.");
    const quantity = Number(order.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) fail("Quantity must be a whole number of at least 1.");
    const fields = { menu: order.menu?.trim(), quantity, price: Math.max(0, Number(order.price) || 0), notes: order.notes?.trim() || null };
    if (!fields.menu) fail("Menu is required.");
    const existing = order.id ? tenant.orders.find((item) => item.id === order.id) || fail("Order not found.") : null;
    if (tenant.max_order_quantity != null) {
      const remaining = tenant.max_order_quantity - totalQuantity(tenant.orders) + Number(existing?.quantity || 0);
      if (quantity > remaining) fail(remaining > 0 ? `Only ${remaining} left in this order room.` : "This order room is sold out.");
    }
    if (existing) Object.assign(existing, fields);
    else tenant.orders.push({ id: newId(), ...fields, is_paid: false, ordered_by_line_user_id: LOCAL_VIEWER_ID, ordered_by_name: profileName || "Guest", created_at: new Date().toISOString() });
    write(data); return { ok: true };
  }

  if (action === "order.pay") {
    const order = findTenant(data, body.tenantId).orders.find((item) => item.id === body.orderId) || fail("Order not found.");
    order.is_paid = !!body.isPaid;
    write(data); return { ok: true };
  }

  if (action === "order.delete") {
    const tenant = findTenant(data, body.tenantId);
    tenant.orders = tenant.orders.filter((order) => order.id !== body.orderId);
    write(data); return { ok: true };
  }

  if (action === "order.archive") {
    const tenant = findTenant(data, body.tenantId);
    if (!tenant.orders.length) fail("There are no orders to close.");
    closeTenant(tenant);
    write(data); return { ok: true };
  }

  if (action === "invite.create" || action === "invite.accept") fail("Inviting friends needs LINE and the server. In offline mode, data stays on this device.");
  if (action === "order.remind") fail("Reminders need LINE and the server. In offline mode, data stays on this device.");
  if (action === "profile.friendship") return { ok: true };
  fail("Unknown action.");
}

// Sync helpers: rooms stay here until the server has accepted them.
export const pendingLocalTenants = () => (typeof window === "undefined" ? [] : read().tenants);
export const removeLocalTenant = (tenantId) => {
  const data = read();
  data.tenants = data.tenants.filter((tenant) => tenant.id !== tenantId);
  write(data);
};
