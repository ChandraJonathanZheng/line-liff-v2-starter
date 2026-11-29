import { formatCurrency, orderTotal } from "../lib/orders";
import { PaymentPill } from "./ui/Feedback";

const columns = ["No.", "Menu", "Quantity", "Ordered by", "Notes", "Status", "Total"];

// Orders of one room. On phones the CSS turns each row into a card, using data-label as the field name.
export default function OrderTable({ id, tenant, viewerId, onTogglePaid, onEdit, onDelete }) {
  return <div className="table-wrap" id={id}><table>
    <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}<th aria-label="Actions" /></tr></thead>
    <tbody>{tenant.orders.length ? tenant.orders.map((order, orderIndex) => {
      const isMine = order.ordered_by_line_user_id === viewerId;
      const canModify = tenant.role === "owner" || isMine;
      return <tr key={order.id} className={isMine ? "my-order" : ""}>
        <td data-label="No.">{String(orderIndex + 1).padStart(2, "0")}</td>
        <td data-label="Menu" className="menu-name">{order.menu}{isMine && <span className="my-order-label">My order</span>}</td>
        <td data-label="Quantity"><span className="quantity">{order.quantity}</span></td>
        <td data-label="Ordered by">{order.ordered_by_name}</td>
        <td data-label="Notes" className="notes">{order.notes || "—"}</td>
        <td data-label="Status" className="payment-status-cell"><span className="payment-status-value"><PaymentPill paid={order.is_paid} />{isMine && <button className={order.is_paid ? "pay-toggle-button undo" : "pay-toggle-button"} onClick={() => onTogglePaid(order)}>{order.is_paid ? "Undo" : "I paid"}</button>}</span></td>
        <td data-label="Total" className="line-total">{formatCurrency(orderTotal(order), tenant.currency_code)}</td>
        <td className="actions">{canModify && <><button aria-label={`Edit ${order.menu} order`} onClick={() => onEdit(order)}>Edit</button><button className="delete-link" aria-label={`Delete ${order.menu} order`} onClick={() => onDelete(order)}>Delete</button></>}</td>
      </tr>;
    }) : <tr><td className="empty-orders" colSpan="8">No orders yet. Be the first to add one.</td></tr>}</tbody>
  </table></div>;
}
