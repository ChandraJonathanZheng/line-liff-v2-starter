/* eslint-disable @next/next/no-img-element -- Supabase signed URLs are dynamic and short-lived. */
import { formatCurrency, formatDeadline, groupTotal, itemCount, orderStatus, orderTotal, stockInfo } from "../lib/orders";
import OrderTable from "./OrderTable";

// One open order room: status, totals, owner tools, menu, order list and the add-order button.
export default function OrderCard({ tenant, revealIndex = 0, viewerId, offlineMode, canAct, listCollapsed, onToggleList, on }) {
  const isOwner = tenant.role === "owner";
  const items = itemCount(tenant.orders);
  const myOrders = tenant.orders.filter((order) => order.ordered_by_line_user_id === viewerId);
  const myTotal = myOrders.reduce((total, order) => total + orderTotal(order), 0);
  const paidCount = tenant.orders.filter((order) => order.is_paid).length;
  const allPaid = tenant.orders.length > 0 && paidCount === tenant.orders.length;
  const myPaid = myOrders.length > 0 && myOrders.every((order) => order.is_paid);
  // Reminders go only to other people; the owner's own unpaid orders do not count.
  const othersUnpaid = tenant.orders.some((order) => !order.is_paid && order.ordered_by_line_user_id !== viewerId);
  const status = orderStatus(tenant.ordering_deadline);
  const orderingClosed = status.className === "closed";
  const stock = stockInfo(tenant);
  const nearlyFull = stock.max != null && !stock.isFull && stock.remaining <= Math.max(1, Math.ceil(stock.max * 0.2));
  const statusLabel = orderingClosed ? status.label : stock.isFull ? "SOLD OUT" : nearlyFull ? `${stock.remaining} LEFT` : status.label;
  const statusClass = orderingClosed ? status.className : stock.isFull ? "closed" : nearlyFull ? "closing" : status.className;
  const listId = `order-list-${tenant.id}`;

  // One figure leads per role: the owner watches the group total, a participant watches what they owe.
  const money = (amount) => formatCurrency(amount, tenant.currency_code);
  const groupPayment = tenant.orders.length === 0 ? "No orders yet" : allPaid ? "All paid" : `${paidCount}/${tenant.orders.length} paid`;
  const myPayment = myOrders.length === 0 ? "No order yet" : myPaid ? "Paid" : "Unpaid";
  const people = { label: "People", value: new Set(tenant.orders.map((order) => order.ordered_by_line_user_id)).size };
  const lead = isOwner
    ? { label: "Group total", value: money(groupTotal(tenant.orders)), note: groupPayment, complete: allPaid }
    : { label: "My order", value: money(myTotal), note: myPayment, complete: myPaid };
  const rest = isOwner
    ? [{ label: "My order", value: money(myTotal) }, people, { label: "My payment", value: myPayment, complete: myPaid }]
    : [{ label: "Group total", value: money(groupTotal(tenant.orders)) }, people, { label: "Payment", value: groupPayment, complete: allPaid }];

  return <section className="order-card" style={{ "--reveal-index": revealIndex }}>
    <header className="order-header">
      <div>
        <p className={`eyebrow room-status ${statusClass}`}>{statusLabel}</p>
        <div className="tenant-title"><h1>{tenant.name}</h1>{isOwner && <button className={stock.isFull ? "edit-tenant highlight" : "edit-tenant"} aria-label={`Edit ${tenant.name} order room`} onClick={on.editRoom}>Edit</button>}</div>
        {tenant.description && <p className="subtitle">{tenant.description}</p>}
      </div>
      <div className="order-count"><strong>{stock.max != null ? `${items}/${stock.max}` : items}</strong><span>items</span></div>
    </header>

    <section className="order-summary" aria-label={`${tenant.name} summary`}>
      <div className="summary-lead">
        <span>{lead.label}</span>
        <strong>{lead.value}</strong>
        <small className={lead.complete ? "payment-complete" : ""}>{lead.note}</small>
      </div>
      {rest.map((stat) => <div key={stat.label}><span>{stat.label}</span><strong className={stat.complete ? "payment-complete" : ""}>{stat.value}</strong></div>)}
    </section>

    {(tenant.ordering_deadline || stock.max != null || tenant.pickup_notes || tenant.payment_notes) && <section className="coordination-details" aria-label={`${tenant.name} coordination details`}>
      {tenant.ordering_deadline && <div><span>Order deadline</span><strong>{formatDeadline(tenant.ordering_deadline)}</strong></div>}
      {stock.max != null && <div className={stock.isFull ? "stock-full" : ""}><span>Maximum order</span><strong>{`${stock.remaining} of ${stock.max} left`}</strong></div>}
      {tenant.pickup_notes && <div><span>Pickup</span><strong>{tenant.pickup_notes}</strong></div>}
      {tenant.payment_notes && <div><span>Payment</span><strong>{tenant.payment_notes}</strong></div>}
    </section>}

    {isOwner && <div className="tenant-tools">
      {!offlineMode && <button className="invite-button" onClick={on.invite}>Invite friends</button>}
      {!offlineMode && othersUnpaid && <button className="invite-button" onClick={on.remindUnpaid}>Remind unpaid</button>}
      <label className="menu-upload"><input type="file" accept="image/*" onChange={on.uploadMenu} />{tenant.menuImageUrl ? "Replace menu" : "Upload menu"}</label>
      <button className={stock.isFull ? "finish-button highlight" : "finish-button"} disabled={!tenant.orders.length} onClick={on.closeOrder}>Close order</button>
    </div>}

    {tenant.menuImageUrl
      ? <section className="menu-section"><button type="button" className="menu-preview" onClick={on.previewMenu} aria-label={`View ${tenant.name} menu`}><img src={tenant.menuImageUrl} alt={`${tenant.name} menu`} /></button></section>
      : !isOwner && <section className="menu-section"><p>The owner hasn&apos;t uploaded a menu yet.</p></section>}

    <div className="order-list-header"><button type="button" className="order-list-toggle" aria-expanded={!listCollapsed} aria-controls={listId} onClick={onToggleList}>{listCollapsed ? `Show orders (${tenant.orders.length}) ▾` : "Hide orders ▴"}</button></div>
    {!listCollapsed && <OrderTable id={listId} tenant={tenant} viewerId={viewerId} onTogglePaid={on.togglePaid} onEdit={on.editOrder} onDelete={on.deleteOrder} />}

    <button className="add-button" onClick={on.addOrder} disabled={!canAct || orderingClosed || stock.isFull}>{orderingClosed ? "The order deadline has passed" : stock.isFull ? "Sold out" : "Add order"}</button>
    {isOwner && <button className="delete-tenant-button" onClick={on.deleteRoom}>Delete order room</button>}
  </section>;
}
