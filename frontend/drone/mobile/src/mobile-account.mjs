// The system browser owns the Portal login. Only the app receives the transaction proof.
export const CALLBACK = "onesadrone://account/callback";
export const SESSION_KEY = "onesa.drone.mobile-session.v1";
export function apiOrigin(development, configured) {
  if (!development || !configured) return "https://drone.onesa.eu";
  const url = new URL(configured);
  if (
    !["127.0.0.1", "localhost", "10.0.2.2"].includes(url.hostname) ||
    !["https:", "http:"].includes(url.protocol) ||
    url.origin !== configured
  )
    throw Error("Use a loopback development origin.");
  return url.origin;
}
const development = typeof __DEV__ !== "undefined" && __DEV__;
const API =
  apiOrigin(development, process.env.EXPO_PUBLIC_DRONE_DEV_ORIGIN) +
  "/api/v1/auth/mobile";
const STATE = /^mobile_[a-zA-Z0-9_-]{43}$/;
const PROOF = /^[a-zA-Z0-9_-]{43}$/;

export async function requestAccount(
  path,
  { body, session, method = "GET" } = {},
) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(API + path, {
      method,
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(session ? { Authorization: "Bearer " + session } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const error = new Error(
        response.status === 401 || response.status === 403
          ? "Your Onesa session or workspace access has changed. Sign in again."
          : ACCOUNT_UNAVAILABLE,
      );
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(deadline);
  }
}

// Three slow requests and their retry delays can outlast the polling period.
// A timer must let the active check finish. Foreground and explicit account
// actions still supersede it, and an old completion cannot clear the new check.
export function createAccountRefresh(revision, verify) {
  let pending = null;
  return async function refresh({ periodic = false } = {}) {
    if (periodic && pending === revision.current) return;
    const attempt = ++revision.current;
    pending = attempt;
    try {
      return await verify(attempt);
    } finally {
      if (pending === attempt) pending = null;
    }
  };
}

// Waits before the second and third verification attempts.
export const VERIFY_RETRY_DELAYS_MS = [1500, 3000];

// No answer, a timeout or a server error may clear on its own; a refusal does not.
export function transientAccountFailure(error) {
  const status = error?.status;
  return status === undefined || status >= 500;
}

// Verify the stored session, retrying only transient failures. A weak field link
// or a busy server should not lock a just-verified operator out of the planner,
// so the caller locks only after every attempt fails. A 401/403 or any other
// refusal is final at once, so revoked access still locks immediately. A newer
// verification supersedes this one: once current() is false, no further
// request is made.
export async function verifyAccount(
  session,
  {
    request = requestAccount,
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    current = () => true,
    delays = VERIFY_RETRY_DELAYS_MS,
  } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request("/account", { session });
    } catch (error) {
      if (attempt >= delays.length || !transientAccountFailure(error) || !current())
        throw error;
      await wait(delays[attempt]);
      if (!current()) throw error;
    }
  }
}

// Fixed account notices. Platform, network and Keychain errors carry developer
// text such as "Aborted" or a native module trace; never show it to an operator.
export const ACCOUNT_UNAVAILABLE =
  "Drone account service is unavailable. Try again when connected.";
export const ACCOUNT_TIMEOUT = "Onesa did not answer in time. Try again.";
export const ACCOUNT_UNEXPECTED =
  "The Onesa account action did not complete. Try again.";
export const EMAIL_UNVERIFIED =
  "Confirm your email address first. Open the link in our email, then sign in again.";
export const SESSION_STORE_FAILED =
  "This device could not keep your Onesa sign-in. Sign in again.";
const FIXED_NOTICES = new Set([
  ACCOUNT_UNAVAILABLE,
  ACCOUNT_TIMEOUT,
  ACCOUNT_UNEXPECTED,
  EMAIL_UNVERIFIED,
  SESSION_STORE_FAILED,
  "Your Onesa session or workspace access has changed. Sign in again.",
  "Invalid sign-in response.",
  "Sign-in was cancelled. You can start again.",
  "Sign-in could not be confirmed. Start again.",
  "Sign-in was interrupted. Start again.",
  "Drone could not establish a session.",
  "Invalid account response.",
  // registration.mjs
  "Unsupported registration entry.",
  "Invalid Identity origin.",
  "Registration did not return to this app.",
]);

export function accountNotice(error) {
  const message = typeof error?.message === "string" ? error.message : "";
  if (FIXED_NOTICES.has(message)) return message;
  if (error?.name === "AbortError") return ACCOUNT_TIMEOUT;
  if (error?.name === "TypeError" && message === "Network request timed out")
    return ACCOUNT_TIMEOUT;
  if (error?.name === "TypeError" && message === "Network request failed")
    return ACCOUNT_UNAVAILABLE;
  return ACCOUNT_UNEXPECTED;
}

// Waits before the second and third Keychain writes.
export const SESSION_STORE_RETRY_DELAYS_MS = [250, 1000];

// The sign-in code is single-use, so a lost write cannot be replayed: the
// operator would have to sign in again. Confirm the write by reading it back,
// retry a failed or unconfirmed write, and report a fixed notice if it never holds.
export async function saveSession(
  store,
  session,
  {
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    delays = SESSION_STORE_RETRY_DELAYS_MS,
  } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      await store.setItemAsync(SESSION_KEY, session, {
        keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      if ((await store.getItemAsync(SESSION_KEY)) === session) return;
    } catch {
      /* Retried below; the native error text is not shown. */
    }
    if (attempt >= delays.length) throw Error(SESSION_STORE_FAILED);
    await wait(delays[attempt]);
  }
}

export async function signIn(openBrowser, request = requestAccount) {
  const start = await request("/start", { method: "POST" });
  const issuer = new URL(start.authorization_url);
  const localIssuer =
    development &&
    ["http:", "https:"].includes(issuer.protocol) &&
    ["localhost", "127.0.0.1", "10.0.2.2"].includes(issuer.hostname);
  const trustedProductionIssuer =
    issuer.protocol === "https:" &&
    issuer.port === "" &&
    ["auth.onesa.eu", "portal.onesa.eu"].includes(issuer.hostname);
  // The Portal's protocol endpoint is /api/v1/identity/auth; the
  // managed OIDC issuer uses /authorize. Match each production host to its
  // exact endpoint rather than accepting arbitrary paths on a trusted origin.
  const trustedProductionPath =
    (issuer.hostname === "auth.onesa.eu" && issuer.pathname === "/authorize") ||
    (issuer.hostname === "portal.onesa.eu" && issuer.pathname === "/api/v1/identity/auth");
  const trustedLocalPath =
    localIssuer &&
    ["/authorize", "/api/v1/identity/auth"].includes(issuer.pathname);
  if (
    (!trustedProductionIssuer && !localIssuer) ||
    (!trustedProductionPath && !trustedLocalPath) ||
    issuer.username ||
    issuer.password ||
    issuer.hash ||
    !STATE.test(start.state) ||
    !PROOF.test(start.proof)
  )
    throw Error("Invalid sign-in response.");
  const result = await openBrowser(issuer.href, CALLBACK);
  if (result.type !== "success")
    throw Error("Sign-in was cancelled. You can start again.");
  const back = new URL(result.url);
  if (
    back.protocol !== "onesadrone:" ||
    back.host !== "account" ||
    back.pathname !== "/callback" ||
    back.username ||
    back.password ||
    back.hash ||
    back.searchParams.getAll("state").length !== 1 ||
    back.searchParams.get("state") !== start.state
  )
    throw Error("Sign-in could not be confirmed. Start again.");
  if (back.searchParams.get("error") === "identity_email_unverified")
    throw Error(EMAIL_UNVERIFIED);
  const codes = back.searchParams.getAll("code");
  if (
    back.searchParams.has("error") ||
    codes.length !== 1 ||
    !codes[0] ||
    codes[0].length > 4096
  )
    throw Error("Sign-in was interrupted. Start again.");
  const { session } = await request("/exchange", {
    method: "POST",
    body: { state: start.state, proof: start.proof, code: codes[0] },
  });
  if (!STATE.test(session)) throw Error("Drone could not establish a session.");
  return session;
}

export function privateStore(store, scope) {
  if (!/^[a-f0-9]{64}$/.test(scope))
    throw Error("Invalid account storage scope.");
  const prefix = "account." + scope + ".";
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    getItemAsync: (key, options) => store.getItemAsync(prefix + key, options),
    setItemAsync: (key, value, options) =>
      store.setItemAsync(prefix + key, value, options),
    deleteItemAsync: (key, options) =>
      store.deleteItemAsync(prefix + key, options),
  };
}
