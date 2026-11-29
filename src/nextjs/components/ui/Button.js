const variants = { primary: "primary-button", secondary: "secondary-button", danger: "danger-button", soft: "tenant-submit-button" };

// Dialog action button. Defaults to type="button" so it never submits a form by accident.
export default function Button({ variant = "primary", className = "", type = "button", ...props }) {
  return <button type={type} className={[variants[variant], className].filter(Boolean).join(" ")} {...props} />;
}
