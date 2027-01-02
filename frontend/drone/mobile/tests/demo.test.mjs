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
  assert.doesNotMatch(savedSession, /Look around first/);
  // Only the button, announced as a link because it opens a web page.
  assert.match(
    signedOut,
    /kind="quiet" role="link"\s+onPress=\{\(\) => openDemo\(\(url\) => Linking\.openURL\(url\), Alert\.alert\)\}>\s+Look around first\s+<\/OpeningButton>/,
  );
  assert.doesNotMatch(home, /sample data|No account needed/i);
  assert.ok(signedOut.indexOf("Plan on this device") < signedOut.indexOf("Look around first"));
});

test("the headline starts below the aircraft, and the demo button is a full touch target", () => {
  const opening = readFileSync(new URL("../src/Opening.jsx", import.meta.url), "utf8");
  assert.match(opening, /marginTop: wide \? 24 : artHeight \* 0\.45 /);
  assert.match(opening, /quiet: \{ minHeight: 44,/);
});
