import { useEffect } from "react";
import { signInHref } from "./productEntry";

/** Always in view while the demo is open: what this is, a way in and a way back. */
export default function DemoBar({ view }: { view: string }) {
  useEffect(() => {
    document.title = `${view} · Onesa Drone demo`;
  }, [view]);
  return (
    <aside className="demo-bar" aria-label="Demo">
      <p>
        Demo with sample data
        <span>Changes stay in this tab and are gone on reload.</span>
      </p>
      <a href="/explore">Back to start</a>
      <a className="demo-sign-in" href={signInHref(view)}>
        Sign in
      </a>
    </aside>
  );
}
