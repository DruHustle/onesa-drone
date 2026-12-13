import test from "node:test";
import assert from "node:assert/strict";
import {
  CALLBACK,
  createAccountRefresh,
  VERIFY_RETRY_DELAYS_MS,
  privateStore,
  signIn,
  transientAccountFailure,
  verifyAccount,
} from "../src/mobile-account.mjs";

const state = "mobile_" + "x".repeat(43);
const session = "mobile_" + "y".repeat(43);
const proof = "z".repeat(43);
function provider() {
  const requests = [];
  const request = async (path, options) => {
    requests.push([path, options]);
    return path === "/start"
      ? { state, proof, authorization_url: "https://portal.onesa.eu/api/v1/identity/auth" }
      : { session };
  };
  return { requests, request };
}
test("the system browser returns to a proof-bound native exchange", async () => {
  const { request, requests } = provider();
  const browser = async (url, callback) => {
    assert.equal(url, "https://portal.onesa.eu/api/v1/identity/auth");
    assert.equal(callback, CALLBACK);
    return {
      type: "success",
      url: CALLBACK + "?state=" + state + "&code=one-use",
    };
  };
  assert.equal(await signIn(browser, request), session);
  assert.deepEqual(requests[1][1].body, { state, proof, code: "one-use" });
});
test("production sign-in accepts only the current Onesa identity issuers", async () => {
  for (const authorization_url of [
    "https://auth.onesa.eu/authorize",
    "https://portal.onesa.eu/api/v1/identity/auth",
  ]) {
    const { requests } = provider();
    const request = async (path, options) => {
      requests.push([path, options]);
      return path === "/start"
        ? { state, proof, authorization_url }
        : { session };
    };
    const result = await signIn(
      async (_url, callback) => ({
        type: "success",
        url: callback + "?state=" + state + "&code=one-use",
      }),
      request,
    );
    assert.equal(result, session);
  }
});

test("untrusted, lookalike, nonstandard-port and non-HTTPS issuers never open the browser", async () => {
  for (const authorization_url of [
    "https://attacker.example/authorize",
    "https://auth.onesa.eu.attacker.example/authorize",
    "https://auth.onesa.eu:444/authorize",
    "http://auth.onesa.eu/authorize",
    "https://auth.onesa.eu/api/v1/identity/auth",
    "https://portal.onesa.eu/authorize",
    "https://portal.onesa.eu/api/v1/identity/auth/evil",
  ]) {
    const { requests } = provider();
    const request = async (path, options) => {
      requests.push([path, options]);
      return {
        state,
        proof,
        authorization_url,
      };
    };
    let opened = false;
    await assert.rejects(
      signIn(async () => {
        opened = true;
        return { type: "cancel" };
      }, request),
      /Invalid sign-in response/,
    );
    assert.equal(opened, false);
    assert.equal(requests.length, 1);
  }
});

test("interruption, wrong callback, duplicate code and changed state discard the exchange", async () => {
  for (const result of [
    { type: "cancel" },
    { type: "success", url: "https://example.test/?state=" + state },
    {
      type: "success",
      url: CALLBACK + "?state=" + state + "&code=first&code=second",
    },
    { type: "success", url: CALLBACK + "?state=unknown&code=test" },
  ]) {
    const { request, requests } = provider();
    await assert.rejects(signIn(async () => result, request));
    assert.equal(requests.length, 1);
  }
});
test("existing device drafts and each Portal subject use separate stable storage", async () => {
  const data = new Map([["draft", "device-only"]]);
  const store = {
    getItemAsync: async (key) => data.get(key),
    deleteItemAsync: async (key) => data.delete(key),
    setItemAsync: async (key, value) => data.set(key, value),
  };
  const one = privateStore(store, "a".repeat(64));
  const two = privateStore(store, "b".repeat(64));
  await one.setItemAsync("draft", "private");
  assert.equal(await two.getItemAsync("draft"), undefined);
  assert.equal(await store.getItemAsync("draft"), "device-only");
  assert.equal(
    await privateStore(store, "a".repeat(64)).getItemAsync("draft"),
    "private",
  );
});

test("release account origin is fixed and device-only storage options survive scoping", async () => {
  const { apiOrigin } = await import("../src/mobile-account.mjs");
  assert.equal(
    apiOrigin(false, "http://localhost:3400"),
    "https://drone.onesa.eu",
  );
  assert.equal(apiOrigin(true, "http://10.0.2.2:3400"), "http://10.0.2.2:3400");
  assert.throws(() => apiOrigin(true, "https://example.test"));
  const received = [];
  const scoped = privateStore(
    {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
      setItemAsync: (...args) => received.push(args),
    },
    "a".repeat(64),
  );
  await scoped.setItemAsync("bench", "record", {
    keychainAccessible: scoped.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  assert.deepEqual(received[0].slice(1), ["record", { keychainAccessible: 6 }]);
});

function failure(status) {
  const error = new Error("synthetic");
  if (status !== undefined) error.status = status;
  return error;
}
function scripted(outcomes) {
  const requests = [];
  const waits = [];
  const request = async (path, options) => {
    requests.push([path, options]);
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { requests, waits, request, wait: async (ms) => { waits.push(ms); } };
}
const profile = { storage_scope: "a".repeat(64) };
test("a transient verification failure is retried before the planner locks", async () => {
  for (const first of [failure(), failure(503), failure(500)]) {
    const io = scripted([first, failure(), profile]);
    assert.equal(await verifyAccount(session, io), profile);
    assert.equal(io.requests.length, 3);
    assert.deepEqual(io.requests[0], ["/account", { session }]);
    assert.deepEqual(io.waits, VERIFY_RETRY_DELAYS_MS);
  }
});
test("a refusal is final at once, so revoked access still locks immediately", async () => {
  for (const status of [401, 403, 404, 429]) {
    const io = scripted([failure(status), profile]);
    await assert.rejects(verifyAccount(session, io), (error) => error.status === status);
    assert.equal(io.requests.length, 1);
    assert.deepEqual(io.waits, []);
  }
  assert.equal(transientAccountFailure(failure(401)), false);
  assert.equal(transientAccountFailure(failure()), true);
});
test("verification gives up after its bounded attempts", async () => {
  const last = failure(502);
  const io = scripted([failure(), failure(503), last, profile]);
  await assert.rejects(verifyAccount(session, io), (error) => error === last);
  assert.equal(io.requests.length, VERIFY_RETRY_DELAYS_MS.length + 1);
  assert.deepEqual(VERIFY_RETRY_DELAYS_MS, [1500, 3000]);
});
test("a newer verification stops an older one from retrying", async () => {
  let live = true;
  const io = scripted([failure(), profile]);
  const wait = async (ms) => { io.waits.push(ms); live = false; };
  await assert.rejects(verifyAccount(session, { ...io, wait, current: () => live }));
  assert.equal(io.requests.length, 1);
  const stale = scripted([failure(), profile]);
  await assert.rejects(verifyAccount(session, { ...stale, current: () => false }));
  assert.deepEqual(stale.waits, []);
});

test("a periodic poll cannot starve a slow session check of its final lock decision", async () => {
  const revision = { current: 0 };
  let locked = false;
  let requests = 0;
  let elapsed = 0;
  const poll = () => refresh({ periodic: true });
  const refresh = createAccountRefresh(revision, async (attempt) => {
    try {
      await verifyAccount(session, {
        current: () => attempt === revision.current,
        wait: async (delay) => { elapsed += delay; },
        request: async () => {
          requests++;
          if (requests === 3) {
            assert.equal(elapsed, 28500);
            await poll(); // Next interval lands during the final request.
            assert.equal(revision.current, attempt);
          }
          elapsed += 12000;
          throw failure();
        },
      });
    } catch (error) {
      assert.equal(error.message, "synthetic");
      if (attempt === revision.current) locked = true;
    }
  });
  await poll();
  assert.equal(requests, 3);
  assert.equal(elapsed, 40500);
  assert.equal(locked, true);
});

test("foreground work supersedes an old refresh and retains its own polling guard", async () => {
  const revision = { current: 0 };
  const pending = [];
  const refresh = createAccountRefresh(revision, (id) =>
    new Promise((resolve) => pending.push({ id, resolve })),
  );
  const old = refresh();
  revision.current++; // Backgrounding revokes the old request.
  const foreground = refresh();
  pending[0].resolve();
  await old;
  await refresh({ periodic: true });
  assert.deepEqual(pending.map(({ id }) => id), [1, 3]);
  pending[1].resolve();
  await foreground;
  const next = refresh({ periodic: true });
  assert.equal(pending[2].id, 4);
  pending[2].resolve();
  await next;
});
