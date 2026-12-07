import { forwardRef, useEffect, useRef, useState } from "react";
import Button from "./Button";
import Modal, { ModalActions } from "./Modal";

// Status messages: spinners, banners and empty states.
export function Spinner() {
  return <span className="spinner" />;
}

export function LoadingState({ label }) {
  return <div className="loading-state"><Spinner /> <span>{label}</span></div>;
}

// Full-screen overlay shown while a request is saving.
export function SavingOverlay() {
  return <div className="request-buffer" role="status" aria-live="polite"><div><Spinner /><strong>Saving changes</strong></div></div>;
}

export function ErrorBanner({ message }) {
  return <p className="app-error" role="alert">{message}</p>;
}

// Island-style pop-up for the result of an action. It grows out of a small pill, then closes itself:
// after 4 s, or 8 s when it carries an action button.
const ISLAND_EXIT_MS = 260;
export function NoticeBanner({ message, action, onClose }) {
  const [leaving, setLeaving] = useState(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  const hasAction = Boolean(action);

  // Timers follow the message, not the render: the page re-renders on every poll.
  useEffect(() => {
    setLeaving(false);
    const visibleMs = hasAction ? 8000 : 4000;
    const leave = window.setTimeout(() => setLeaving(true), visibleMs);
    const close = window.setTimeout(() => onCloseRef.current(), visibleMs + ISLAND_EXIT_MS);
    return () => { window.clearTimeout(leave); window.clearTimeout(close); };
  }, [message, hasAction]);

  const dismiss = () => { setLeaving(true); window.setTimeout(() => onCloseRef.current(), ISLAND_EXIT_MS); };

  return <div className={leaving ? "island leaving" : "island"} role="status">
    <span className="island-message">{message}</span>
    {action && <span className="island-action">{action}</span>}
    <button type="button" className="island-close" onClick={dismiss} aria-label="Close notification">×</button>
  </div>;
}

// Shown when offline mode starts; hides itself after 3 s or when closed. It shows again the next time offline mode starts.
const OFFLINE_VISIBLE_MS = 3000;
const OFFLINE_EXIT_MS = 250;
export function OfflineBanner({ liffError }) {
  const [state, setState] = useState("visible");
  useEffect(() => {
    const leave = window.setTimeout(() => setState("leaving"), OFFLINE_VISIBLE_MS);
    const hide = window.setTimeout(() => setState("hidden"), OFFLINE_VISIBLE_MS + OFFLINE_EXIT_MS);
    return () => { window.clearTimeout(leave); window.clearTimeout(hide); };
  }, []);
  const dismiss = () => { setState("leaving"); window.setTimeout(() => setState("hidden"), OFFLINE_EXIT_MS); };
  if (state === "hidden") return null;
  return <div className={state === "leaving" ? "offline-notice leaving" : "offline-notice"} role="status">
    <p><strong>Offline mode.</strong> {liffError ? "LINE isn't connected" : "Can't reach the server"}. Rooms and orders are saved on this device and sync to the server {liffError ? "when you open the app from LINE again" : "when the connection is back"}.</p>
    <button type="button" className="offline-close" onClick={dismiss} aria-label="Close offline notice">×</button>
  </div>;
}

// Centered dialog asking people who have not added the Official Account to add it;
// otherwise LINE cannot deliver their invoices. The ref goes to the dialog box for the page's focus trap.
export const FriendPrompt = forwardRef(function FriendPrompt({ onAdd, onClose }, ref) {
  return <Modal ref={ref} className="confirm-modal friend-modal" labelledBy="friend-prompt-title">
    <h2 id="friend-prompt-title">Get your invoices on LINE</h2>
    <p>Add Order Together on LINE to get your invoices and payment reminders.</p>
    <ModalActions>
      <Button variant="secondary" onClick={onClose}>Not now</Button>
      <Button autoFocus onClick={onAdd}>Add on LINE</Button>
    </ModalActions>
  </Modal>;
});

export function EmptyState({ title, text, actionLabel, onAction, actionDisabled }) {
  return <section className="empty-tab"><h1>{title}</h1><p>{text}</p>{actionLabel && <button className="empty-cta" onClick={onAction} disabled={actionDisabled}>{actionLabel}</button>}</section>;
}

export function PaymentPill({ paid }) {
  return <span className={paid ? "payment-pill paid" : "payment-pill unpaid"}>{paid ? "Paid" : "Unpaid"}</span>;
}
