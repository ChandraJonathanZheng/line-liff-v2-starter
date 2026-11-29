import { forwardRef, useState } from "react";
import { currencies, localDateTimeValue } from "../lib/orders";
import Button from "./ui/Button";
import Modal, { ModalActions, ModalHeading } from "./ui/Modal";

// Create or edit an order room. Holds its own field state, seeded from `tenant` when editing.
const TenantModal = forwardRef(function TenantModal({ tenant, onCancel, onSave, onError }, ref) {
  const [name, setName] = useState(tenant?.name || "");
  const [description, setDescription] = useState(tenant?.description || "");
  const [currency, setCurrency] = useState(tenant?.currency_code || "TWD");
  const [deadline, setDeadline] = useState(localDateTimeValue(tenant?.ordering_deadline));
  const [pickupNotes, setPickupNotes] = useState(tenant?.pickup_notes || "");
  const [paymentNotes, setPaymentNotes] = useState(tenant?.payment_notes || "");
  const [maxOrder, setMaxOrder] = useState(tenant?.max_order_quantity ?? "");

  const submit = (event) => {
    event.preventDefault();
    const maxOrderQuantity = maxOrder === "" ? null : Number(maxOrder);
    if (maxOrderQuantity !== null && (!Number.isInteger(maxOrderQuantity) || maxOrderQuantity < 1)) { onError("Maximum order must be a whole number of at least 1."); return; }
    onSave({ name, description, currencyCode: currency, orderingDeadline: deadline || null, pickupNotes, paymentNotes, maxOrderQuantity });
  };

  return <Modal ref={ref} as="form" className="tenant-modal" labelledBy="tenant-dialog-title" onSubmit={submit}>
    <ModalHeading id="tenant-dialog-title" eyebrow={tenant ? "EDIT ROOM" : "NEW ROOM"} title={tenant ? "Edit order room" : "Create an order room"} />
    <label>Merchant / restaurant name<input autoFocus required value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Chatime" /></label>
    <label>Currency<select value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((code) => <option value={code} key={code}>{code}</option>)}</select></label>
    <label>Note for participants <small>(optional)</small><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="e.g. Please order before noon" rows="3" /></label>
    <label>Ordering deadline <small>(optional)</small><input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} /></label>
    <label>Pickup instructions <small>(optional)</small><textarea value={pickupNotes} onChange={(event) => setPickupNotes(event.target.value)} placeholder="e.g. Pick up at the lobby at 12:30 PM" rows="2" /></label>
    <label>Payment instructions <small>(optional)</small><textarea value={paymentNotes} onChange={(event) => setPaymentNotes(event.target.value)} placeholder="e.g. Transfer to BCA 123456789" rows="2" /></label>
    <label>Maximum order <small>(optional, total portions)</small><input type="number" min="1" step="1" inputMode="numeric" value={maxOrder} onChange={(event) => setMaxOrder(event.target.value)} placeholder="Unlimited" /></label>
    <ModalActions>
      <Button variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant="soft">{tenant ? "Save" : "Create room"}</Button>
    </ModalActions>
  </Modal>;
});
export default TenantModal;
