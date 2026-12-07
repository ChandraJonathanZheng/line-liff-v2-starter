// Pure helpers for order rooms: money, stock, deadlines and history.
export const emptyOrder = { menu: "", quantity: 1, price: "", notes: "" };
export const currencies = ["TWD", "USD", "IDR", "SGD", "JPY"];
export const formatCurrency = (amount, currency = "TWD") =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "JPY" ? 0 : 2,
  }).format(Number(amount || 0));
export const orderTotal = (order) =>
  Number(order.quantity || 0) * Number(order.price || 0);
export const itemCount = (orders = []) =>
  orders.reduce((total, order) => total + Number(order.quantity), 0);
export const groupTotal = (orders = []) =>
  orders.reduce((total, order) => total + orderTotal(order), 0);

// Maximum Order counts total portions. max = null means unlimited.
export const stockInfo = (tenant, editingOrder = null) => {
  const used = (tenant?.orders || []).reduce(
    (total, order) => total + Number(order.quantity || 0),
    0,
  );
  const max = tenant?.max_order_quantity ?? null;
  if (max == null)
    return {
      max: null,
      used,
      remaining: Infinity,
      allowed: Infinity,
      isFull: false,
    };
  const remaining = Math.max(max - used, 0);
  return {
    max,
    used,
    remaining,
    allowed: remaining + Number(editingOrder?.quantity || 0),
    isFull: remaining === 0,
  };
};

export const localDateTimeValue = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
};
export const formatDeadline = (value) =>
  value
    ? new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "Not set";

// History lists only rooms closed within this window; older rooms stay stored but hidden.
const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const archivedAt = (tenant) =>
  tenant.archived_at ||
  tenant.archives?.[0]?.archived_at ||
  tenant.updated_at ||
  tenant.created_at;
export const isRecentlyArchived = (tenant) => {
  if (!tenant.is_archived) return false;
  const time = new Date(archivedAt(tenant)).getTime();
  return Number.isNaN(time) || Date.now() - time < HISTORY_WINDOW_MS;
};

export const orderStatus = (deadline) => {
  if (!deadline) return { label: "OPEN", className: "open" };
  const difference = new Date(deadline).getTime() - Date.now();
  if (difference <= 0) return { label: "DEADLINE PASSED", className: "closed" };
  if (difference <= 2 * 60 * 60 * 1000)
    return { label: "CLOSING SOON", className: "closing" };
  return { label: "OPEN", className: "open" };
};
