import { formatCurrency } from "../lib/orders";

// A closed room in History: a collapsible card listing each archived checkout.
export default function ArchiveCard({ tenant, open, onToggle }) {
  const latestArchive = tenant.archives?.[0];
  return <details className="order-card archive-tenant-card" open={open}>
    <summary className="order-header archive-tenant-summary" onClick={(event) => { event.preventDefault(); onToggle(); }}>
      <div>
        <p className="eyebrow">CLOSED</p>
        <div className="tenant-title"><h1>{tenant.name}</h1></div>
        <p className="subtitle">{tenant.description || "View the completed order summary."}</p>
        {latestArchive && <p className="archive-summary">{latestArchive.total_items} items · {formatCurrency(latestArchive.total_amount, latestArchive.currency_code || tenant.currency_code)}</p>}
      </div>
      <span className="archive-toggle-label">Show</span>
    </summary>
    <section className="archive-section">
      <p className="eyebrow">ORDER HISTORY</p>
      {tenant.archives?.map((archive) => <article className="archive-record" key={archive.id}>
        <div className="archive-record-heading"><span>{new Date(archive.archived_at).toLocaleDateString("en-US", { dateStyle: "medium" })}</span><span>{archive.max_order_quantity ? `${archive.total_items}/${archive.max_order_quantity}` : archive.total_items} items · {formatCurrency(archive.total_amount, archive.currency_code || tenant.currency_code)}</span></div>
        <ul>{archive.orders.map((order) => <li key={order.id}>{order.quantity}× {order.menu} <span>{order.ordered_by_name}</span></li>)}</ul>
      </article>)}
    </section>
  </details>;
}
