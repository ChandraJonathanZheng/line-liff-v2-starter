// Wordmark shown once per session while LINE sign-in and the first fetch run behind it.
export default function Splash({ leaving }) {
  return <div className={leaving ? "splash leaving" : "splash"} aria-hidden="true">
    <div className="splash-mark">
      <div className="splash-words"><span className="splash-order">Order</span><span className="splash-together">Together</span></div>
      <span className="splash-line" />
    </div>
  </div>;
}
