import { forwardRef } from "react";

// Backdrop + dialog box. The ref goes to the dialog box so the page can trap focus inside it.
const Modal = forwardRef(function Modal({ as: Tag = "section", className = "", labelledBy, children, ...props }, ref) {
  return <div className="modal-backdrop"><Tag ref={ref} className={className ? `modal ${className}` : "modal"} role="dialog" aria-modal="true" aria-labelledby={labelledBy} {...props}>{children}</Tag></div>;
});
export default Modal;

export function ModalHeading({ id, eyebrow, title }) {
  return <div className="modal-heading"><p className="eyebrow">{eyebrow}</p><h2 id={id}>{title}</h2></div>;
}

export function ModalActions({ children }) {
  return <div className="modal-actions">{children}</div>;
}
