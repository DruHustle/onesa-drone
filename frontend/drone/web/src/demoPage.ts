// The public demo has its own address. Each page load decides once, from the path
// alone, whether it is the demo. No storage, cookie, query or click can change that
// answer afterwards, and leaving the demo is always a full page load, so the demo
// can never answer for a real workspace and a real workspace never runs in the demo.
export const demoPath = "/demo";

export function isDemoPath(pathname: string) {
  return pathname === demoPath || pathname === demoPath + "/";
}

export const demoPage =
  typeof location !== "undefined" && isDemoPath(location.pathname);

/** Something the demo does not pretend to do. The message says what it needs. */
export class AccountNeededError extends Error {
  constructor(message = "This part works with your own workspace, so it needs an account.") {
    super(message);
    this.name = "AccountNeededError";
  }
}
