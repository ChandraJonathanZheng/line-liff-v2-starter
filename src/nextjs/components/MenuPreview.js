/* eslint-disable @next/next/no-img-element -- Supabase signed URLs are dynamic and short-lived. */
import { forwardRef } from "react";

// Full-screen menu image. Clicking outside the image or on × closes it.
const MenuPreview = forwardRef(function MenuPreview({ url, name, onClose }, ref) {
  return <div ref={ref} className="modal-backdrop menu-preview-backdrop" role="dialog" aria-modal="true" aria-label={`${name} menu preview`} onClick={onClose}>
    <button type="button" className="menu-preview-close" onClick={onClose} aria-label="Close menu preview">×</button>
    <img className="menu-preview-full" src={url} alt={`${name} menu`} onClick={(event) => event.stopPropagation()} />
  </div>;
});
export default MenuPreview;
