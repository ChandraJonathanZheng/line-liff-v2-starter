const tabs = [["order", "Active"], ["archive", "History"]];

export default function TopTabs({ activeTab, counts, onChange }) {
  return <nav className="top-tabs" aria-label="Order navigation">
    {tabs.map(([id, label]) => <button key={id} className={activeTab === id ? "top-tab active" : "top-tab"} aria-current={activeTab === id ? "page" : undefined} onClick={() => onChange(id)}>{label} ({counts[id]})</button>)}
  </nav>;
}
