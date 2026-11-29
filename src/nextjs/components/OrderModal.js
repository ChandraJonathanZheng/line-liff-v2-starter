import { forwardRef } from "react";
import { formatCurrency, orderTotal } from "../lib/orders";
import Button from "./ui/Button";
import Modal, { ModalActions, ModalHeading } from "./ui/Modal";

// Add or edit one order. `stock` is read from the latest poll so the quantity limit stays current.
const OrderModal = forwardRef(function OrderModal({ tenant, order, stock, profileName, form, onChange, error, isWorking, blocked, onCancel, onSubmit, onViewMenu }, ref) {
  return <Modal ref={ref} as="form" labelledBy="order-dialog-title" onSubmit={onSubmit}>
    <ModalHeading id="order-dialog-title" eyebrow={order ? "EDIT ORDER" : "NEW ORDER"} title={order ? "Edit your order" : `Add an order to ${tenant?.name}`} />
    <div className="profile-summary"><span>Ordering as</span><strong>{profileName}</strong></div>
    {tenant?.menuImageUrl && <button type="button" className="view-menu-link" onClick={onViewMenu}>View {tenant.name} menu</button>}
    <label>Menu<input autoFocus required name="menu" value={form.menu} onChange={onChange} placeholder="e.g. Brown Sugar Boba Milk" /></label>
    <div className="form-grid">
      <label>Quantity<input required min="1" step="1" {...(Number.isFinite(stock.allowed) && stock.allowed > 0 ? { max: stock.allowed } : {})} inputMode="numeric" type="number" name="quantity" value={form.quantity} onChange={onChange} /></label>
      <label>Unit price ({tenant?.currency_code || "TWD"}) <small>optional</small><input min="0" inputMode="numeric" type="number" name="price" value={form.price} onChange={onChange} placeholder="250" /></label>
    </div>
    {stock.max != null && <p className={stock.allowed > 0 ? "stock-hint" : "stock-hint full"}>{stock.allowed > 0 ? `You can order up to ${stock.allowed} (${stock.used}/${stock.max} taken).` : "This room is sold out."}</p>}
    <p className="form-total">Order total <strong>{formatCurrency(orderTotal(form), tenant?.currency_code)}</strong></p>
    <label>Notes <small>(optional)</small><textarea name="notes" value={form.notes || ""} onChange={onChange} placeholder="e.g. less ice, 50% sugar" rows="3" /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <ModalActions>
      <Button variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button type="submit" disabled={isWorking || blocked}>{blocked ? "Sold out" : order ? "Save changes" : "Add order"}</Button>
    </ModalActions>
  </Modal>;
});
export default OrderModal;
