import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actionLabel,
  commandFeedback,
  lifecycleProgress,
  lifecycleStep,
  needsConfirmation,
  nextStep,
} from "../src/missionFlow.ts";
import {
  connectionLabel,
  missionReportCsv,
  trackingStatus,
} from "../src/consoleText.ts";

test("every mission state maps to exactly one lifecycle step", () => {
  const expected = {
    requested: "requested",
    planned: "planned",
    validated: "validated",
    authorized: "authorized",
    taking_off: "flight",
    outbound: "flight",
    delivering: "flight",
    returning: "flight",
    landing: "flight",
    paused: "flight",
    completed: "finished",
    cancelled: "finished",
    aborted: "finished",
  };
  for (const [state, step] of Object.entries(expected))
    assert.equal(lifecycleStep(state), step, state);
  // An unknown future state never claims progress it has not made.
  assert.equal(lifecycleStep("unrecognised"), "requested");
});

test("progress marks earlier steps done, one current step, and later steps upcoming", () => {
  const validated = lifecycleProgress("validated").map((s) => s.status);
  assert.deepEqual(validated, ["done", "done", "current", "upcoming", "upcoming", "upcoming"]);
  const flying = lifecycleProgress("outbound").map((s) => s.status);
  assert.deepEqual(flying, ["done", "done", "done", "done", "current", "upcoming"]);
  const finished = lifecycleProgress("completed").map((s) => s.status);
  assert.deepEqual(finished, ["done", "done", "done", "done", "done", "done"]);
  for (const state of ["requested", "planned", "authorized", "paused"])
    assert.equal(lifecycleProgress(state).filter((s) => s.status === "current").length, 1, state);
});

test("next steps name the operator's next action in plain language", () => {
  assert.match(nextStep({ state: "requested" }, true), /plan and assign/);
  assert.match(nextStep({ state: "planned" }, true), /validate preflight/);
  assert.match(nextStep({ state: "validated" }, true), /authorize/);
  assert.equal(
    nextStep({ state: "authorized", authorized_until: 1000 }, true, () => "10:05"),
    "Next: launch before 10:05, when authorization expires. Safety checks run again at launch.",
  );
  assert.match(nextStep({ state: "outbound" }, true), /Abort returns it to virtual home/);
  assert.match(nextStep({ state: "paused" }, true), /recover/);
  assert.match(nextStep({ state: "completed", delivered: true }, true), /^Delivered/);
  assert.match(nextStep({ state: "completed", delivered: false }, true), /without a delivery/);
  assert.match(nextStep({ state: "cancelled" }, true), /new delivery/);
  // Viewers are told who can act instead of being shown a dead end.
  assert.match(nextStep({ state: "requested" }, false), /An operator can take this step/);
  assert.doesNotMatch(nextStep({ state: "completed", delivered: true }, false), /operator/);
});

test("command feedback keeps its stage words and never invents success", () => {
  assert.deepEqual(commandFeedback("pending", "launch", "Parcel"), {
    tone: "pending",
    text: "Pending: Simulation launch · Parcel. Waiting for the simulator…",
  });
  assert.equal(commandFeedback("done", "abort", "Parcel").tone, "success");
  assert.match(commandFeedback("done", "abort", "Parcel").text, /^Done: Abort to virtual home · Parcel/);
  const failed = commandFeedback("failed", "inspect", "SIM-1", "Aircraft changed; reload before retrying");
  assert.equal(failed.tone, "error");
  assert.equal(failed.text, "Failed: Inspection record · SIM-1. Aircraft changed; reload before retrying.");
  assert.match(commandFeedback("timeout", "plan", "P", "Simulation command expired before execution").text, /^Timed out: .*expired before execution\.$/);
  assert.match(commandFeedback("timeout", "plan", "P").text, /Check the latest state/);
  assert.match(commandFeedback("unknown", "plan", "P").text, /^Acknowledgement unavailable: .*Check the latest state/);
  assert.equal(actionLabel("some_new_action"), "some new action");
});

test("only the irreversible cancellation asks for confirmation", () => {
  assert.equal(needsConfirmation("cancel"), true);
  // Abort is the safety action, and decommission can be restored.
  for (const action of ["abort", "decommission", "launch", "recover", "plan"])
    assert.equal(needsConfirmation(action), false, action);
});

test("connection states read as plain language", () => {
  assert.equal(connectionLabel("receiving"), "Live");
  assert.equal(connectionLabel("connecting"), "Connecting…");
  assert.equal(connectionLabel("updates delayed"), "Updates delayed");
  assert.equal(connectionLabel("updates unavailable"), "Updates unavailable");
});

test("the CSV report holds the JSON report's mission fields and cannot run formulas", () => {
  const csv = missionReportCsv([
    { id: "m-1", state: "completed", scenario: "nominal", delivered: true },
    { id: "=HYPERLINK(\"x\")", state: "aborted", scenario: "low_battery", delivered: false },
  ]);
  assert.equal(
    csv,
    '"mission_id","state","scenario","delivered"\r\n' +
      '"m-1","completed","nominal","yes"\r\n' +
      '"\'=HYPERLINK(""x"")","aborted","low_battery","no"\r\n',
  );
  assert.doesNotMatch(csv, /label|destination|origin|tracking/);
});

test("recipients see a delivery status, never an internal state name", () => {
  assert.equal(trackingStatus("outbound", false), "On the way");
  assert.equal(trackingStatus("returning", true), "Delivered");
  assert.equal(trackingStatus("completed", true), "Delivered");
  assert.equal(trackingStatus("completed", false), "Not delivered");
  assert.equal(trackingStatus("aborted", false), "Stopped before delivery");
  assert.equal(trackingStatus("future_state", false), "In progress");
});
