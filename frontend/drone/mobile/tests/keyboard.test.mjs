import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../App.jsx", import.meta.url), "utf8");

test("every planner page makes room for the keyboard once on each system", () => {
  const opening = app.match(/<KeyboardAvoidingView [^>]*>/g);
  assert.equal(opening?.length, 1);
  assert.match(opening[0], /style=\{styles\.scroll\} behavior="padding"/);
  assert.match(opening[0], /enabled=\{Platform\.OS==="android"\}/);
  const start = app.indexOf(opening[0]), end = app.indexOf("</KeyboardAvoidingView>");
  const inside = app.slice(start, end), outside = app.slice(0, start) + app.slice(end);
  for (const part of ["<ScrollView ", "</ScrollView>", "<Input ", "<ObservationLog ", "<BenchPanel "]) {
    assert.ok(inside.includes(part), part);
    assert.ok(!outside.includes(part), part);
  }
  assert.match(inside, /<ScrollView [^>]*automaticallyAdjustKeyboardInsets /);
  assert.ok(app.indexOf("styles.tabRail") > end);
});
