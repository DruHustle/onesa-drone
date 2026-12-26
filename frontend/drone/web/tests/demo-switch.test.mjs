import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { isDemoPath } from "../src/demoPage.ts";

// The switch is read once per page load, so each address runs in its own process.
function load(address, script) {
  const setup = `
    const calls = [];
    const noStorage = { getItem() { calls.push("storage"); return null; },
      setItem() { calls.push("storage"); }, removeItem() { calls.push("storage"); } };
    globalThis.location = new URL(${JSON.stringify(address)});
    for (const name of ["sessionStorage", "localStorage"])
      Object.defineProperty(globalThis, name, { configurable: true, value: noStorage });
    globalThis.fetch = async (url, init) => { calls.push(init.method + " " + url); return Response.json({ id: "real" }); };
    globalThis.EventSource = class extends EventTarget { constructor(url) { super(); calls.push("stream " + url); } close() {} };
    const { api, APIError } = await import("./src/api.ts");
    const { subscribeToOperations } = await import("./src/operationsStream.ts");
    const { requestedView, signInHref } = await import("./src/productEntry.ts");
  `;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", setup + script],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test("only the demo address itself is the demo", () => {
  for (const path of ["/demo", "/demo/"]) assert.equal(isDemoPath(path), true, path);
  for (const path of ["/", "/console", "/explore", "/demo/x", "/demos", "/Demo", "//demo", "/console/demo", "/demo%2F", "/track"])
    assert.equal(isDemoPath(path), false, path);
});

test("the demo page sends nothing and stores nothing, whatever the console asks", () => {
  const result = load("https://drone.onesa.eu/demo?view=route", `
    const snapshots = [], statuses = [];
    const user = await api("/auth/me");
    const settings = await api("/settings");
    const operations = await api("/operations");
    const mission = operations.missions.find((m) => m.label.startsWith("First-aid"));
    const planned = await api("/missions/" + mission.id + "/commands", "POST", { action: "plan", revision: mission.revision });
    const history = await api("/missions/" + mission.id + "/history");
    const created = await api("/missions", "POST", { label: "Mine", package_weight: 1, package_kind: "standard",
      origin: mission.origin, destination: mission.destination, scenario: "nominal", scheduled_at: null }, "key");
    const refused = await api("/missions/" + mission.id + "/commands", "POST", { action: "launch", revision: 0 }).catch((e) => e);
    const account = {};
    for (const [path, method] of [
      ["/auth/config", "GET"], ["/auth/login", "POST"], ["/auth/logout", "POST"], ["/auth/workspaces", "GET"],
      ["/auth/oidc/start", "POST"], ["/users", "GET"], ["/users", "POST"], ["/settings", "PUT"], ["/security", "GET"],
      ["/infrastructure", "GET"], ["/flight-plans/preview", "POST"], ["/tracking/abc", "GET"],
      ["//evil.example/auth/me", "GET"], ["/missions/x/commands", "DELETE"], ["/anything", "GET"],
    ]) account[method + " " + path] = await api(path, method, {}).then(() => "answered", (e) => e.name);
    const stop = subscribeToOperations((value) => snapshots.push(value), (s) => statuses.push(s), () => calls.push("expired"));
    await new Promise((done) => setTimeout(done, 1300));
    stop();
    const count = snapshots.length;
    await new Promise((done) => setTimeout(done, 1200));
    console.log(JSON.stringify({ calls, user, settings, planned: planned.state, events: history.events.length,
      created, refused: [refused instanceof APIError, refused.status, refused.message], account, statuses,
      moved: snapshots[0].at < snapshots.at(-1).at, stopped: snapshots.length === count, mode: snapshots[0].mode,
      view: requestedView(), signIn: signInHref("Route planning") }));
  `);
  assert.deepEqual(result.calls, []);
  assert.equal(result.user.csrf, "");
  assert.equal(result.user.role, "operator");
  assert.equal(result.user.global_admin ?? false, false);
  assert.equal(result.user.identity_managed ?? false, false);
  assert.equal(result.planned, "planned");
  assert.equal(result.events, 2);
  assert.equal(result.created.mission.label, "Mine");
  assert.equal(result.created.tracking_token, "");
  assert.deepEqual(result.refused, [true, 422, "Mission changed; reload before retrying"]);
  assert.deepEqual([...new Set(Object.values(result.account))], ["AccountNeededError"], JSON.stringify(result.account));
  assert.deepEqual(result.statuses, ["receiving"]);
  assert.equal(result.mode, "simulation");
  assert.ok(result.moved && result.stopped);
  assert.equal(result.view, "Route planning");
  assert.equal(result.signIn, "/console?view=route");
});

test("every other address keeps using the real workspace, whatever its query says", () => {
  for (const address of ["/console?view=demo&demo=1#/demo", "/", "/demo/other", "/track"]) {
    const result = load("https://drone.onesa.eu" + address, `
      const user = await api("/auth/me");
      const stop = subscribeToOperations(() => {}, () => {}, () => {});
      stop();
      console.log(JSON.stringify({ calls: calls.filter((c) => c !== "storage"), user }));
    `);
    assert.deepEqual(result.calls, ["GET /api/v1/auth/me", "stream /api/v1/stream"], address);
    assert.deepEqual(result.user, { id: "real" });
  }
});

test("the demo folder has no way to reach the network or browser storage", async () => {
  const folder = new URL("../src/demo/", import.meta.url);
  const files = await readdir(folder);
  assert.deepEqual(files.sort(), ["backend.ts", "planner.ts", "sampleData.ts", "world.ts"]);
  for (const file of files) {
    const source = await readFile(new URL(file, folder), "utf8");
    assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|document|cookie)\b/, file);
    assert.doesNotMatch(source, /[\w.+-]+@[\w-]+\.\w+|\+\d{6,}/, `${file} holds no contact details`);
  }
});
