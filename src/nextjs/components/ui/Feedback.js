// Status messages: spinners, banners and empty states.
export function Spinner() {
  return <span className="spinner" />;
}

export function LoadingState({ label }) {
  return <div className="loading-state"><Spinner /> <span>{label}</span></div>;
}

// Full-screen overlay shown while a request is saving.
export function SavingOverlay() {
  return <div className="request-buffer" role="status" aria-live="polite"><div><Spinner /><strong>Saving changes</strong><small>Please wait a moment…</small></div></div>;
}

export function ErrorBanner({ message }) {
  return <p className="app-error" role="alert">{message}</p>;
}

export function NoticeBanner({ message, action, onClose }) {
  return <div className="app-notice" role="status"><span>{message}</span><span className="notice-actions">{action}<button onClick={onClose}>Close</button></span></div>;
}

export function OfflineBanner({ liffError }) {
  return <p className="offline-notice" role="status"><strong>Offline mode</strong> — {liffError ? "LINE tidak tersambung" : "server tidak tersambung"}. Room dan order disimpan di perangkat ini dulu, lalu otomatis disinkronkan ke server {liffError ? "saat aplikasi dibuka lagi dari LINE" : "begitu koneksi kembali"}.</p>;
}

export function EmptyState({ title, text, actionLabel, onAction, actionDisabled }) {
  return <section className="empty-tab"><h1>{title}</h1><p>{text}</p>{actionLabel && <button className="empty-cta" onClick={onAction} disabled={actionDisabled}>{actionLabel}</button>}</section>;
}

export function PaymentPill({ paid }) {
  return <span className={paid ? "payment-pill paid" : "payment-pill unpaid"}>{paid ? "Paid" : "Unpaid"}</span>;
}
