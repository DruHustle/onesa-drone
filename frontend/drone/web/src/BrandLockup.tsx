// Onesa product lockup: the Drone mark, "onesa", then a small "drone" on the
// same baseline. One component everywhere the brand shows, so the standard
// (mark + onesa + small product name) stays consistent. Colours and size come
// from CSS variables on .brand-lockup; the parts are hidden from assistive
// technology so the lockup reads once, as "Onesa Drone".
export default function BrandLockup() {
  return (
    <span className="brand-lockup" role="img" aria-label="Onesa Drone">
      <svg
        className="brand-mark"
        viewBox="0 0 64 64"
        aria-hidden="true"
        focusable="false"
      >
        <rect className="brand-mark-tile" width="64" height="64" rx="14" />
        <path
          className="brand-mark-orbit"
          d="M32 12 38 26 52 32 38 38 32 52 26 38 12 32 26 26Z"
          strokeWidth="4"
          strokeLinejoin="round"
        />
      </svg>
      <span className="brand-text" aria-hidden="true">
        <span className="brand-word">onesa</span>
        <span className="brand-product">drone</span>
      </span>
    </span>
  );
}
