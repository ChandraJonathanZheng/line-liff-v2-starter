// LINE messages for orders: invoice, payment receipt, owner payment alert and payment reminder.
// Each builder returns one Flex Message; notify() sends it and records the result in line_notifications.
import { formatCurrency, orderTotal } from "../orders";
import { pushMessage } from "./lineMessaging";

const INK = "#18263d";
const MUTED = "#748096";
const BLUE = "#286eea";

const text = (value, extra = {}) => ({ type: "text", text: String(value), wrap: true, ...extra });
const row = (label, value, extra = {}) => ({
  type: "box", layout: "horizontal", spacing: "md",
  contents: [text(label, { size: "sm", color: MUTED, flex: 3 }), text(value, { size: "sm", color: INK, align: "end", flex: 4, ...extra })],
});
const separator = { type: "separator", margin: "md" };

const orderRows = (order, currency) => [
  row(`${order.quantity}× ${order.menu}`, formatCurrency(orderTotal(order), currency)),
  ...(order.notes ? [text(order.notes, { size: "xs", color: MUTED })] : []),
];

// Pickup and payment instructions the owner wrote for the room.
const roomNotes = (tenant) => [
  ...(tenant.payment_notes ? [row("Payment", tenant.payment_notes)] : []),
  ...(tenant.pickup_notes ? [row("Pickup", tenant.pickup_notes)] : []),
];

function bubble({ label, title, lead, rows, total, currency, notes = [] }) {
  const liffId = process.env.LIFF_ID;
  return {
    type: "bubble",
    header: { type: "box", layout: "vertical", spacing: "xs", contents: [text(label, { size: "xs", weight: "bold", color: BLUE }), text(title, { size: "xl", weight: "bold", color: INK })] },
    body: {
      type: "box", layout: "vertical", spacing: "sm",
      contents: [
        ...(lead ? [text(lead, { size: "sm", color: INK })] : []),
        ...rows,
        separator,
        row("Total", formatCurrency(total, currency), { weight: "bold", size: "md" }),
        ...(notes.length ? [separator, ...notes] : []),
      ],
    },
    ...(liffId ? { footer: { type: "box", layout: "vertical", contents: [{ type: "button", style: "primary", color: BLUE, action: { type: "uri", label: "Open order room", uri: `https://liff.line.me/${liffId}` } }] } } : {}),
  };
}

const flex = (altText, contents) => ({ type: "flex", altText: altText.slice(0, 400), contents });

export function invoiceMessage(tenant, order, { updated = false } = {}) {
  const currency = tenant.currency_code;
  const total = orderTotal(order);
  return flex(
    `${updated ? "Updated invoice" : "Invoice"} for ${tenant.name}: ${formatCurrency(total, currency)}`,
    bubble({ label: updated ? "Updated invoice" : "Invoice", title: tenant.name, rows: orderRows(order, currency), total, currency, notes: roomNotes(tenant) }),
  );
}

export function receiptMessage(tenant, order) {
  const currency = tenant.currency_code;
  const total = orderTotal(order);
  return flex(
    `You marked your ${tenant.name} order as paid: ${formatCurrency(total, currency)}`,
    bubble({ label: "Payment receipt", title: tenant.name, lead: "You marked this order as paid.", rows: orderRows(order, currency), total, currency }),
  );
}

export function ownerPaidMessage(tenant, order) {
  const currency = tenant.currency_code;
  const total = orderTotal(order);
  return flex(
    `${order.ordered_by_name} paid ${formatCurrency(total, currency)} for ${tenant.name}`,
    bubble({ label: "Payment", title: tenant.name, lead: `${order.ordered_by_name} marked their order as paid.`, rows: orderRows(order, currency), total, currency }),
  );
}

export function reminderMessage(tenant, orders) {
  const currency = tenant.currency_code;
  const total = orders.reduce((sum, order) => sum + orderTotal(order), 0);
  return flex(
    `Payment reminder for ${tenant.name}: ${formatCurrency(total, currency)}`,
    bubble({ label: "Payment reminder", title: tenant.name, lead: "Your order is not paid yet.", rows: orders.flatMap((order) => orderRows(order, currency)), total, currency, notes: roomNotes(tenant) }),
  );
}

// Sends one message and logs it. Never throws.
export async function notify(db, { kind, tenantId, orderId = null, to, message }) {
  const result = await pushMessage(to, [message]);
  try {
    await db.query(
      "insert into line_notifications (kind, tenant_id, order_id, line_user_id, status, error) values ($1, $2, $3, $4, $5, $6)",
      [kind, tenantId, orderId, to, result.status, result.error],
    );
  } catch (error) {
    console.error("Notification log failed", error);
  }
  return result;
}
