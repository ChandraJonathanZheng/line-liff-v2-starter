// Grey placeholders shaped like the cards, shown while rooms load or the tab changes.
function OrderCardSkeleton() {
  return <div className="order-card skeleton-card">
    <span className="sk sk-status" />
    <span className="sk sk-title" />
    <div className="sk-grid"><span className="sk sk-block lead" /><span className="sk sk-block" /><span className="sk sk-block" /><span className="sk sk-block" /></div>
    <span className="sk sk-row" />
    <span className="sk sk-row" />
    <span className="sk sk-button" />
  </div>;
}

function ArchiveCardSkeleton() {
  return <div className="order-card skeleton-card archive">
    <span className="sk sk-title" />
    <span className="sk sk-caption" />
  </div>;
}

export default function SkeletonList({ variant, count = 1 }) {
  const Card = variant === "archive" ? ArchiveCardSkeleton : OrderCardSkeleton;
  return <div className="skeleton-list" role="status">
    <span className="sr-only">Loading order rooms…</span>
    {Array.from({ length: count }, (_, index) => <Card key={index} />)}
  </div>;
}
