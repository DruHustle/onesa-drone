import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { planRoute, RuleError, toPoint, toXY, zones } from "../src/demo/planner.ts";
import { fleet, rota, scenarios } from "../src/demo/sampleData.ts";
import { DemoWorld, operationalSummary } from "../src/demo/world.ts";
import { fleetAlerts, aircraftActivity } from "../src/fleetView.ts";

const start = 1_800_000_000;
const flying = ["taking_off", "outbound", "delivering", "returning", "landing"];
const read = async (path) =>
  JSON.parse(await readFile(new URL("../../../../" + path, import.meta.url)));
const byLabel = (world, text) =>
  world.snapshot().missions.find((mission) => mission.label.startsWith(text));
const command = (world, mission, action, options) =>
  world.commandMission(mission.id, mission.revision, action, options);

test("the demo planner gives the simulator's own answers", async () => {
  const { home, cases } = await read("tests/fixtures/demo_planner_reference.json");
  assert.ok(cases.length > 10);
  for (const item of cases) {
    const plan = () =>
      planRoute(home, toPoint(item.to, home), item.aircraft, item.weight);
    if (item.refused) {
      assert.throws(plan, (error) => error instanceof RuleError && error.message === item.refused);
      continue;
    }
    assert.deepEqual(
      plan().alternatives.map((route) => ({
        distance_m: route.distance_m,
        duration_min: route.duration_min,
        energy_percent: route.energy_percent,
        points: route.waypoints.length,
      })),
      item.routes,
    );
  }
});

test("the demo offers exactly the simulator's scenarios", async () => {
  assert.deepEqual(scenarios, await read("simulation/scenarios/catalog.json"));
});

test("the sample workspace opens with one flight in the air, one low reserve and replays", () => {
  const world = new DemoWorld(start);
  const { aircraft, missions, mode, at } = world.snapshot(start);
  assert.equal(mode, "simulation");
  assert.equal(at, start);
  assert.equal(aircraft.length, fleet.length);
  const air = missions.filter((mission) => flying.includes(mission.state));
  assert.equal(air.length, 1);
  assert.equal(air[0].state, "outbound");
  assert.deepEqual(
    fleetAlerts(aircraft, missions).map((alert) => alert.text),
    ["SIM-03 Heron is at 17%, too low for the 25% reserve."],
  );
  const states = missions.map((mission) => mission.state);
  assert.equal(states.filter((state) => state === "completed").length, 3);
  assert.equal(states.filter((state) => state === "aborted").length, 1);
  assert.equal(states.filter((state) => state === "requested").length, 3);
  for (const mission of missions) {
    assert.ok(mission.created_at <= start, "Sample history lies in the past");
    const { events, telemetry } = world.history(mission.id);
    assert.equal(events[0].state, "requested");
    if (["completed", "aborted"].includes(mission.state)) {
      assert.ok(telemetry.length > 60, `${mission.label} has a full replay`);
      assert.ok(telemetry.every((sample) => sample.mode === "simulation"));
      assert.equal(events.at(-1).state, mission.state);
    }
  }
});

test("a flight progresses with time, keeps clear of the restriction, lands and hands over", () => {
  const world = new DemoWorld(start);
  const first = world.snapshot().missions.find((mission) => flying.includes(mission.state));
  const seen = [first.state];
  let now = start;
  let progress = first.last_telemetry.progress_percent;
  let battery = first.last_telemetry.battery_percent;
  while (!["completed", "aborted"].includes(seen.at(-1))) {
    world.advance(++now);
    assert.ok(now < start + 600, "The sample flight ends");
    const mission = world.snapshot().missions.find((item) => item.id === first.id);
    const sample = mission.last_telemetry;
    assert.ok(sample.progress_percent >= progress);
    assert.ok(sample.battery_percent <= battery);
    const [x, y] = toXY(sample.position, mission.origin);
    if (sample.altitude_m === 60)
      assert.ok(Math.hypot(x - zones[0].x, y - zones[0].y) > zones[0].radius + 20);
    progress = sample.progress_percent;
    battery = sample.battery_percent;
    if (mission.state !== seen.at(-1)) seen.push(mission.state);
  }
  assert.deepEqual(seen, ["outbound", "delivering", "returning", "landing", "completed"]);
  assert.equal(progress, 100);
  const elapsed = now - start + 34;
  assert.ok(Math.abs(elapsed - first.plan.duration_min * 60) <= 2, "It takes as long as planned");
  world.advance(now + 10);
  const next = world.snapshot().missions.find((mission) => flying.includes(mission.state));
  assert.ok(next && next.id !== first.id, "The next sample flight has started");
});

test("a visitor's delivery follows the product's order of checks and really flies", () => {
  const world = new DemoWorld(start);
  let mission = byLabel(world, "First-aid restock");
  assert.throws(() => command(world, mission, "launch"), /Fresh simulation authorization required/);
  assert.throws(() => command(world, mission, "validate"), /requires a planned mission/);
  mission = command(world, mission, "plan");
  assert.equal(mission.state, "planned");
  assert.throws(
    () => world.commandMission(mission.id, mission.revision - 1, "validate"),
    /Mission changed; reload/,
  );
  mission = command(world, mission, "validate");
  mission = command(world, mission, "authorize");
  mission = command(world, mission, "launch");
  assert.equal(mission.state, "taking_off");
  assert.throws(
    () => world.commandAircraft(mission.aircraft_id, 1, "charge", ""),
    /Aircraft changed or is reserved/,
  );
  world.advance(start + 400);
  mission = byLabel(world, "First-aid restock");
  assert.equal(mission.state, "completed");
  assert.equal(mission.delivered, true);
  const used = world.aircraft.find((item) => item.id === mission.aircraft_id);
  assert.equal(used.status === "available" || used.active_mission_id !== mission.id, true);
});

test("sample flights stay one at a time after a visitor flies a waiting sample delivery", () => {
  const world = new DemoWorld(start);
  const own = world.registerAircraft({
    name: "Visitor quad", model: "Own", manufacturer: "Own",
    category: "multirotor", capacity: 5, endurance: 45,
  });
  const sampleFleet = fleet.map((item) => item.id);
  let mine = byLabel(world, "First-aid restock");
  for (const action of ["plan", "validate", "authorize", "launch"])
    mine = command(world, mine, action, action === "plan" ? { aircraft_id: own.id } : {});
  let landings = 0;
  let quiet = 0;
  let last;
  for (let now = start; now < start + 3 * 3600; now += 2) {
    world.advance(now);
    const air = world.snapshot().missions.filter(
      (mission) => flying.includes(mission.state) && mission.id !== mine.id,
    );
    assert.ok(air.length <= 1, `${air.length} sample flights after ${now - start} s`);
    quiet = air.length ? 0 : quiet + 2;
    assert.ok(quiet <= 30, "The next sample flight follows shortly");
    if (!air.length) continue;
    assert.ok(rota.some((item) => item.label === air[0].label));
    assert.ok(sampleFleet.includes(air[0].aircraft_id), "It never takes the visitor's aircraft");
    if (last && last !== air[0].id) landings++;
    last = air[0].id;
  }
  assert.ok(landings > 20, `${landings} sample flights followed each other`);
  // The fleet is not used up: the visitor can still plan with their own aircraft.
  const { origin, destination } = mine;
  const next = world.createMission({
    label: "Later", package_weight: 1, package_kind: "standard",
    origin, destination, scenario: "nominal", scheduled_at: null,
  });
  world.commandAircraft(own.id, world.aircraft.find((item) => item.id === own.id).revision, "charge", "");
  assert.equal(command(world, next, "plan", { aircraft_id: own.id }).state, "planned");
});

test("battery alerts say too low only below the reserve that applies", () => {
  const parked = (battery) => ({ ...fleet[0], battery, active_mission_id: null });
  const words = (battery, reserve) => [
    ...fleetAlerts([parked(battery)], [], reserve).map((alert) => alert.text),
    aircraftActivity(parked(battery), [], reserve).text,
  ];
  assert.deepEqual(words(24.9, 25), [
    "SIM-01 Kestrel is at 24%, too low for the 25% reserve.",
    "Recharge before the next flight",
  ]);
  for (const battery of [25, 29.6])
    assert.deepEqual(words(battery, 25), [
      `SIM-01 Kestrel is at ${Math.floor(battery)}%, close to the 25% reserve. Recharge soon.`,
      "Recharge soon",
    ]);
  assert.deepEqual(words(30, 25), ["Multirotor"]);
  // A workspace with a higher reserve is told about its own limit.
  assert.match(words(38, 40)[0], /at 38%, too low for the 40% reserve/);
  assert.match(words(42, 40)[0], /at 42%, close to the 40% reserve/);
});

test("a delivery that is too heavy waits until the low aircraft is recharged", () => {
  const world = new DemoWorld(start);
  let mission = byLabel(world, "Spare rotors");
  assert.throws(() => command(world, mission, "plan"), /Insufficient estimated energy|capacity/);
  assert.ok(world.dispatch().unassigned.some((item) => item.mission_id === mission.id));
  const heron = world.aircraft.find((item) => item.name === "SIM-03 Heron");
  assert.equal(aircraftActivity(heron, []).state, "low reserve");
  world.commandAircraft(heron.id, heron.revision, "charge", "");
  assert.equal(world.snapshot().aircraft.find((item) => item.id === heron.id).battery, 100);
  assert.deepEqual(fleetAlerts(world.snapshot().aircraft, []), []);
  mission = command(world, mission, "plan");
  assert.equal(mission.aircraft_id, heron.id);
});

test("rehearsed failures return or hold exactly where the product does", () => {
  for (const { id } of scenarios.filter((scenario) => scenario.id !== "nominal")) {
    const world = new DemoWorld(start);
    const { origin, destination } = byLabel(world, "First-aid restock");
    let mission = world.createMission({
      label: "Rehearsal", package_weight: 1, package_kind: "standard",
      origin, destination, scenario: id, scheduled_at: null,
    });
    for (const action of ["plan", "validate", "authorize", "launch"])
      mission = command(world, mission, action);
    world.advance(start + 60);
    mission = byLabel(world, "Rehearsal");
    if (["gps_degradation", "obstruction", "aircraft_fault"].includes(id)) {
      assert.equal(mission.state, "paused", id);
      assert.equal(fleetAlerts([], [mission]).length, 1);
      command(world, mission, "recover");
    } else assert.equal(mission.state, "returning", id);
    world.advance(start + 400);
    mission = byLabel(world, "Rehearsal");
    assert.equal(mission.state, "aborted", id);
    assert.equal(mission.delivered, false, id);
  }
});

test("callers cannot change the sample workspace through what they were given", () => {
  const world = new DemoWorld(start);
  const given = world.snapshot();
  given.aircraft[0].battery = 0;
  given.missions[0].state = "completed";
  assert.notEqual(world.snapshot().aircraft[0].battery, 0);
  assert.equal(world.snapshot().missions[0].state, "outbound");
});

test("a tab left open for a day neither stalls nor grows without limit", () => {
  const world = new DemoWorld(start);
  for (let hour = 1; hour <= 24; hour++) world.advance(start + hour * 3600);
  const { missions } = world.snapshot();
  assert.ok(missions.length <= 40);
  assert.equal(missions.filter((mission) => mission.state === "requested").length, 3);
  assert.ok(world.clock <= start + 24 * 3600 && world.clock > start + 24 * 3600 - 2);
});

test("the demo assistant only reads the sample workspace", () => {
  const text = operationalSummary(new DemoWorld(start).snapshot());
  assert.match(text, /4 aircraft; 8 deliveries/);
  assert.match(text, /SIM-03 Heron/);
  assert.match(text, /do not establish real flight capability/);
});
