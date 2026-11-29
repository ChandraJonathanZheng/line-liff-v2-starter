/* eslint-disable @next/next/no-img-element -- Supabase signed URLs are dynamic and short-lived. */
import { formatCurrency, formatDeadline, groupTotal, itemCount, orderStatus, orderTotal, stockInfo } from "../lib/orders";
import OrderTable from "./OrderTable";

// One open order room: status, totals, owner tools, menu, order list and the add-order button.
export default function OrderCard({ tenant, index, viewerId, offlineMode, canAct, listCollapsed, onToggleList, on }) {
  const isOwner = tenant.role === "owner";
  const items = itemCount(tenant.orders);
  const myOrders = tenant.orders.filter((order) => order.ordered_by_line_user_id === viewerId);
  const myTotal = myOrders.reduce((total, order) => total + orderTotal(order), 0);
  const paidCount = tenant.orders.filter((order) => order.is_paid).length;
  const allPaid = tenant.orders.length > 0 && paidCount === tenant.orders.length;
  const myPaid = myOrders.length > 0 && myOrders.every((order) => order.is_paid);
  const status = orderStatus(tenant.ordering_deadline);
  const orderingClosed = status.className === "closed";
  const stock = stockInfo(tenant);
  const nearlyFull = stock.max != null && !stock.isFull && stock.remaining <= Math.max(1, Math.ceil(stock.max * 0.2));
  const statusLabel = orderingClosed ? status.label : stock.isFull ? "SOLD OUT" : nearlyFull ? `${stock.remaining} LEFT` : status.label;
  const statusClass = orderingClosed ? status.className : stock.isFull ? "closed" : nearlyFull ? "closing" : status.className;
  const listId = `order-list-${tenant.id}`;

  return <section className="order-card">
    <header className="order-header">
      <div>
        <p className={`eyebrow room-status ${statusClass}`}>ORDER ROOM {index + 1} · {statusLabel}</p>
        <div className="tenant-title"><h1>{tenant.name}</h1>{isOwner && <button className={stock.isFull ? "edit-tenant highlight" : "edit-tenant"} aria-label={`Edit ${tenant.name} order room`} onClick={on.editRoom}>Edit</button>}</div>
        <p className="subtitle">{tenant.description || (orderingClosed ? "The ordering deadline has passed." : "Add your order before this room closes.")}</p>
      </div>
      <div className="order-count"><strong>{stock.max != null ? `${items}/${stock.max}` : items}</strong><span>items</span></div>
    </header>

    <section className="order-summary" aria-label={`${tenant.name} summary`}>
      <div><span>Group total</span><strong>{formatCurrency(groupTotal(tenant.orders), tenant.currency_code)}</strong></div>
      <div><span>My order</span><strong>{formatCurrency(myTotal, tenant.currency_code)}</strong></div>
      <div><span>People</span><strong>{new Set(tenant.orders.map((order) => order.ordered_by_line_user_id)).size}</strong></div>
      <div><span>My status</span><strong className={myPaid ? "payment-complete" : ""}>{myOrders.length === 0 ? "No order yet" : myPaid ? "Paid" : "Unpaid"}</strong></div>
      <div><span>Payment</span><strong className={allPaid ? "payment-complete" : ""}>{allPaid ? "All paid" : `${paidCount}/${tenant.orders.length} paid`}</strong></div>
    </section>

    <section className="coordination-details" aria-label={`${tenant.name} coordination details`}>
      <div><span>Order deadline</span><strong>{formatDeadline(tenant.ordering_deadline)}</strong></div>
      {stock.max != null && <div className={stock.isFull ? "stock-full" : ""}><span>Maximum order</span><strong>{stock.isFull ? `Sold out · ${stock.used}/${stock.max} items` : `${stock.remaining} of ${stock.max} left`}</strong></div>}
      {tenant.pickup_notes && <div><span>Pickup</span><strong>{tenant.pickup_notes}</strong></div>}
      {tenant.payment_notes && <div><span>Payment</span><strong>{tenant.payment_notes}</strong></div>}
    </section>

    {isOwner && <div className="tenant-tools">
      {!offlineMode && <button className="invite-button" onClick={on.invite}>Invite friends</button>}
      <label className="menu-upload"><input type="file" accept="image/*" onChange={on.uploadMenu} />{tenant.menuImageUrl ? "Replace menu" : "Upload menu"}</label>
      <button className={stock.isFull ? "finish-button highlight" : "finish-button"} disabled={!tenant.orders.length} onClick={on.closeOrder}>Close order</button>
    </div>}

    <section className="menu-section">
      <div><p className="eyebrow">MERCHANT MENU</p><p>{tenant.menuImageUrl ? "Tap the image to view the full menu." : isOwner ? "Upload one menu image so friends can see the options." : "The room owner has not uploaded a menu yet."}</p></div>
      {tenant.menuImageUrl && <button type="button" className="menu-preview" onClick={on.previewMenu} aria-label={`View ${tenant.name} menu`}><img src={tenant.menuImageUrl} alt={`${tenant.name} menu`} /></button>}
    </section>

    <div className="order-list-header"><p className="eyebrow">ORDER LIST · {tenant.orders.length}</p><button type="button" className="order-list-toggle" aria-expanded={!listCollapsed} aria-controls={listId} onClick={onToggleList}>{listCollapsed ? "Show list ▾" : "Hide list ▴"}</button></div>
    {!listCollapsed && <OrderTable id={listId} tenant={tenant} viewerId={viewerId} onTogglePaid={on.togglePaid} onEdit={on.editOrder} onDelete={on.deleteOrder} />}

    <button className="add-button" onClick={on.addOrder} disabled={!canAct || orderingClosed || stock.isFull}>{orderingClosed ? "The ordering deadline has passed" : stock.isFull ? `Sold out — max ${stock.max} reached` : <><span>＋</span>{stock.max != null ? `Add order (${stock.remaining} left)` : "Add order"}</>}</button>
    {isOwner && <button className="delete-tenant-button" onClick={on.deleteRoom}>Delete order room</button>}
  </section>;
}
