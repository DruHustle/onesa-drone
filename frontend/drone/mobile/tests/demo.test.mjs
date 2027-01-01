import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoAddress, openDemo } from "../src/demo.mjs";

test("the demo opens in the browser, and the address is shown if it cannot", async () => {
  const opened = [], alerts = [];
  const alert = (...words) => alerts.push(words);
  await openDemo(async (url) => opened.push(url), alert);
  assert.deepEqual(opened, ["https://drone.onesa.eu/demo"]);
  assert.deepEqual(alerts, []);
  await openDemo(async () => { throw new Error("No browser"); }, alert);
  assert.deepEqual(alerts, [["Page not opened", `Open ${demoAddress} in your browser.`]]);
});

test("people who are not signed in can look around first, after the other ways in", () => {
  const home = readFileSync(new URL("../src/AccountHome.jsx", import.meta.url), "utf8");
  const [savedSession, signedOut, ...rest] = home
    .slice(home.indexOf("{locked && !!notice ? ("), home.indexOf("</Opening>"))
    .split(") : (");
  assert.equal(rest.length, 0);
  assert.doesNotMatch(savedSession, /OpeningAside/);
  assert.match(signedOut, /title="Look around first" hint="Demo with sample data\. No account needed\."/);
  assert.match(signedOut, /openDemo\(\(url\) => Linking\.openURL\(url\), Alert\.alert\)/);
  assert.ok(signedOut.indexOf("Plan on this device") < signedOut.indexOf("Look around first"));
});
