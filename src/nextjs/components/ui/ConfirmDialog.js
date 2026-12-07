import { forwardRef } from "react";
import Button from "./Button";
import Modal, { ModalActions } from "./Modal";

// Centered yes/no dialog. Cancel gets focus first so Enter never confirms a destructive action by accident.
const ConfirmDialog = forwardRef(function ConfirmDialog({ id, title, children, confirmLabel, confirmVariant = "danger", onCancel, onConfirm }, ref) {
  return <Modal ref={ref} className="confirm-modal" labelledBy={id}>
    <h2 id={id}>{title}</h2>
    {children}
    <ModalActions>
      <Button autoFocus variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button variant={confirmVariant} onClick={onConfirm}>{confirmLabel}</Button>
    </ModalActions>
  </Modal>;
});
export default ConfirmDialog;
