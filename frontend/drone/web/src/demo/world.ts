// The demo's workspace: sample aircraft and deliveries that live in this page only
// and are gone on reload. It follows the simulator's rules and lifecycle, but one
// real second is one simulated second, so a flight takes as long as its plan says.
import type { Aircraft, History, Mission, Operations, Point, Sample } from "../types";
import {
  dispatchPreview,
  launchIssues,
  legSeconds,
  pathMetres,
  pathPosition,
  planRoute,
  RuleError,
  toPoint,
} from "./planner.ts";
import {
  airborneSeconds,
  finished,
  fleet,
  home,
  pauseBetweenFlights,
  rota,
  waiting,
  type SampleDelivery,
} from "./sampleData.ts";

const phaseSeconds = 15; // take-off, drop-off and landing
const scenarioSeconds = 50; // when a rehearsed failure happens
const retainedSamples = 600;
const retainedMissions = 40;
const longestCatchUp = 1800;
const active = ["taking_off", "outbound", "delivering", "returning", "landing"];
const over = ["completed", "cancelled", "aborted"];
const holds = ["gps_degradation", "obstruction", "aircraft_fault"];

type Flight = {
  seconds: number;
  phase: number;
  /** Way home, set when the return starts. */
  home?: Point[];
  homeSeconds?: number;
  held?: { state: string; phase: number };
};
type Entry = {
  mission: Mission;
  flight: Flight;
  events: History["events"];
  telemetry: Sample[];
  sample: boolean;
};
type NewDelivery = {
  label: string;
  package_weight: number;
  package_kind: string;
  origin: Point;
  destination: Point;
  scenario: string;
  scheduled_at: number | null;
};
type AircraftInput = Pick<
  Aircraft,
  "name" | "model" | "manufacturer" | "category" | "capacity" | "endurance"
>;

export class DemoWorld {
  clock: number;
  aircraft: Aircraft[];
  private entries: Entry[] = [];
  private serial = 0;
  private turn = 0;
  private nextSampleAt = Infinity;
  private rotaFlight?: Entry;

  constructor(now: number) {
    this.clock = now;
    this.aircraft = fleet.map(({ inspected, ...item }) => ({
      ...item,
      maintenance: inspected
        ? [{ at: now - inspected * 3600, action: "inspect", note: "Sample inspection, no findings" }]
        : [],
    }));
    for (const item of [...finished, ...waiting].sort((a, b) => b.minutesAgo - a.minutesAgo)) {
      this.clock = now - item.minutesAgo * 60;
      const entry = this.add(
        {
          ...this.request(item),
          scheduled_at: item.startsIn ? now + item.startsIn : null,
        },
        true,
      );
      if (!item.aircraft) continue;
      this.launchSample(entry, item.aircraft);
      while (active.includes(entry.mission.state)) this.step();
    }
    this.clock = now - airborneSeconds;
    this.startNextSample();
    this.advance(now);
  }

  /** Bring the page's simulator up to the given time, one simulated second at a time. */
  advance(now: number) {
    if (now < this.clock - 5 || now > this.clock + longestCatchUp)
      this.clock = Math.min(now, Math.max(this.clock, now - longestCatchUp));
    while (this.clock + 1 <= now) this.step();
  }

  snapshot(now = this.clock): Operations {
    const missions = this.entries.map((entry) => entry.mission);
    const counts: Record<string, number> = {};
    for (const { state } of missions) counts[state] = (counts[state] ?? 0) + 1;
    return structuredClone({
      aircraft: this.aircraft,
      missions,
      counts,
      mode: "simulation",
      at: now,
      truncated: { aircraft: false, missions: false },
    });
  }

  history(id: string): History {
    const { events, telemetry } = this.find(id);
    return structuredClone({
      events,
      telemetry,
      retention_samples: retainedSamples,
    });
  }

  dispatch() {
    return structuredClone(
      dispatchPreview(
        this.entries
          .map((entry) => entry.mission)
          .filter((mission) => mission.state === "requested")
          .reverse(),
        this.free(),
        this.clock,
      ),
    );
  }

  createMission(input: NewDelivery) {
    return structuredClone(this.add(input, false).mission);
  }

  registerAircraft(input: AircraftInput) {
    this.checkName(input.name);
    const item: Aircraft = {
      ...input,
      id: `demo-own-${++this.serial}`,
      status: "available",
      battery: 100,
      firmware: "sim-1.0",
      connectivity: "simulated",
      active_mission_id: null,
      revision: 1,
      maintenance: [],
    };
    this.aircraft.push(item);
    this.aircraft.sort((a, b) => a.name.localeCompare(b.name));
    return structuredClone(item);
  }

  editAircraft(id: string, revision: number, input: AircraftInput) {
    const item = this.parked(id, revision);
    this.checkName(input.name, id);
    Object.assign(item, input);
    item.revision++;
    return structuredClone(item);
  }

  commandAircraft(id: string, revision: number, action: string, note: string) {
    const item = this.parked(id, revision);
    if (action === "decommission") item.status = "decommissioned";
    else if (action === "restore") item.status = "available";
    else if (action === "charge") item.battery = 100;
    else if (action === "inspect")
      item.maintenance.push({ at: this.clock, action, note });
    else throw new RuleError("Unknown aircraft action");
    item.revision++;
    return structuredClone(item);
  }

  commandMission(
    id: string,
    revision: number,
    action: string,
    options: { route_index?: number; aircraft_id?: string; scheduled_at?: number } = {},
  ) {
    const entry = this.find(id);
    const { mission } = entry;
    if (mission.revision !== revision)
      throw new RuleError("Mission changed; reload before retrying");
    const aircraft = this.aircraft.find((item) => item.id === mission.aircraft_id);
    const requires = (states: string[], message: string) => {
      if (!states.includes(mission.state)) throw new RuleError(message);
    };
    switch (action) {
      case "plan":
        requires(["requested"], "Planning requires a requested mission");
        this.assign(entry, options.route_index ?? 0, options.aircraft_id);
        break;
      case "validate":
        requires(["planned"], "Preflight requires a planned mission");
        this.check(mission, aircraft!);
        this.move(entry, "validated", "Explicit payload, route, geofence, battery and simulated identity rules passed");
        break;
      case "authorize":
        requires(["validated"], "Authorization requires a validated mission");
        mission.authorized_until = this.clock + 300;
        this.move(entry, "authorized", "Demo operator authorized simulation only; expires in five minutes");
        break;
      case "launch":
        if (mission.state !== "authorized" || (mission.authorized_until ?? 0) < this.clock)
          throw new RuleError("Fresh simulation authorization required");
        this.check(mission, aircraft!);
        aircraft!.status = "in_mission";
        aircraft!.revision++;
        this.move(entry, "taking_off", "Simulation launched");
        break;
      case "cancel":
        if (over.includes(mission.state)) throw new RuleError("Mission is terminal");
        if (active.includes(mission.state) || mission.state === "paused") {
          mission.outcome = "cancelled";
          this.sendHome(entry, "Operator cancellation; virtual return");
        } else {
          this.release(aircraft);
          this.move(entry, "cancelled", "Cancelled before simulation launch");
        }
        break;
      case "abort":
        requires(active, "Abort requires an active simulation");
        mission.outcome = "aborted";
        this.sendHome(entry, "Operator abort; virtual return");
        break;
      case "recover":
        requires(["paused"], "Recovery requires a held simulation");
        mission.outcome = "aborted";
        this.sendHome(entry, "Operator recovery to virtual home");
        break;
      case "replan":
      case "reschedule":
        requires(["planned", "validated", "authorized"], "Reschedule/replan requires an unlaunched plan");
        this.release(aircraft);
        Object.assign(mission, { aircraft_id: null, plan: {}, authorized_until: null });
        if (action === "reschedule")
          mission.scheduled_at = options.scheduled_at ?? this.clock + 300;
        this.move(entry, "requested", "Previous plan and authorization invalidated");
        break;
      default:
        throw new RuleError("Unknown mission action");
    }
    return structuredClone(mission);
  }

  private find(id: string) {
    const entry = this.entries.find((item) => item.mission.id === id);
    if (!entry) throw new RuleError("Record not found");
    return entry;
  }

  private free() {
    return this.aircraft.filter(
      (item) => item.status === "available" && !item.active_mission_id,
    );
  }

  private parked(id: string, revision: number) {
    const item = this.aircraft.find((candidate) => candidate.id === id);
    if (!item || item.revision !== revision || item.active_mission_id)
      throw new RuleError("Aircraft changed or is reserved");
    return item;
  }

  private checkName(name: string, except?: string) {
    if (this.aircraft.some((item) => item.name === name && item.id !== except))
      throw new RuleError("Aircraft identifier already exists");
  }

  private request(item: SampleDelivery): NewDelivery {
    return {
      label: item.label,
      package_weight: item.weight,
      package_kind: item.kind,
      origin: home,
      destination: toPoint(item.to, home),
      scenario: item.scenario ?? "nominal",
      scheduled_at: null,
    };
  }

  private add(input: NewDelivery, sample: boolean) {
    const id = `demo-${String(++this.serial).padStart(3, "0")}`;
    const entry: Entry = {
      mission: {
        ...input,
        id,
        aircraft_id: null,
        state: "requested",
        tick: 0,
        revision: 1,
        created_at: this.clock,
        authorized_until: null,
        delivered: false,
        outcome: null,
        plan: {},
        last_telemetry: {},
      },
      flight: { seconds: 0, phase: 0 },
      events: [],
      telemetry: [],
      sample,
    };
    this.log(entry, "Delivery and package registered");
    this.entries.unshift(entry);
    // A tab left open keeps flying: let the oldest finished sample go.
    if (this.entries.length > retainedMissions) {
      const oldest = this.entries
        .filter((item) => item.sample && over.includes(item.mission.state))
        .at(-1);
      if (oldest) this.entries.splice(this.entries.indexOf(oldest), 1);
    }
    return entry;
  }

  private assign(entry: Entry, routeIndex: number, aircraftId?: string) {
    const { mission } = entry;
    const reasons = new Set<string>();
    const plans = this.free()
      .filter((item) => !aircraftId || item.id === aircraftId)
      .flatMap((item) => {
        try {
          return [{ item, plan: planRoute(mission.origin, mission.destination, item, mission.package_weight, routeIndex) }];
        } catch (error) {
          reasons.add((error as Error).message);
          return [];
        }
      })
      .sort((a, b) => a.plan.energy_percent! - b.plan.energy_percent!);
    if (!plans.length)
      throw new RuleError([...reasons].sort().join("; ") || "No compatible aircraft available");
    const [{ item, plan }] = plans;
    item.active_mission_id = mission.id;
    item.revision++;
    mission.aircraft_id = item.id;
    mission.plan = plan;
    this.move(entry, "planned", "Lowest feasible estimated energy assignment; aircraft reserved");
  }

  private check(mission: Mission, aircraft: Aircraft) {
    const issues = launchIssues(mission, aircraft, this.clock);
    if (issues.length) throw new RuleError(issues.join("; "));
  }

  private log(entry: Entry, reason: string) {
    entry.events.push({
      id: `${entry.mission.id}-${entry.events.length}`,
      at: this.clock,
      state: entry.mission.state,
      detail: { reason },
      correlation_id: `${entry.mission.id}-${entry.flight.seconds}s`,
    });
  }

  private move(entry: Entry, state: string, reason: string) {
    entry.mission.state = state;
    entry.mission.revision++;
    entry.flight.phase = 0;
    this.log(entry, reason);
  }

  private release(aircraft?: Aircraft) {
    if (!aircraft) return;
    aircraft.active_mission_id = null;
    aircraft.status = "available";
    aircraft.revision++;
  }

  private sendHome(entry: Entry, reason: string) {
    const { mission, flight } = entry;
    const held = flight.held;
    flight.held = undefined;
    // A return or landing that already started carries on from where it is.
    if (["returning", "landing"].includes(mission.state)) {
      mission.revision++;
      this.log(entry, reason);
    } else if (held && ["returning", "landing"].includes(held.state)) {
      this.move(entry, held.state, reason);
      flight.phase = held.phase;
    } else {
      this.move(entry, "returning", reason);
      const route = mission.plan.waypoints!;
      const last = mission.last_telemetry.position ?? mission.origin;
      const reached =
        mission.last_telemetry.flight_mode === "delivering"
          ? route.length - 1
          : this.passed(entry);
      // Fly the checked route backwards instead of cutting across a restriction.
      flight.home = [last, ...route.slice(0, reached + 1).reverse()];
      flight.homeSeconds = Math.max(5, Math.ceil(pathMetres(flight.home, mission.origin) / 10));
    }
  }

  private passed({ mission, flight }: Entry) {
    const flown = Math.max(0, flight.seconds - phaseSeconds) / legSeconds(mission.plan);
    return pathPosition(mission.plan.waypoints!, flown, mission.origin).passed;
  }

  private step() {
    this.clock++;
    for (const entry of [...this.entries])
      if (active.includes(entry.mission.state)) this.fly(entry);
    if (this.clock >= this.nextSampleAt) this.startNextSample();
  }

  private fly(entry: Entry) {
    const { mission, flight } = entry;
    const aircraft = this.aircraft.find((item) => item.id === mission.aircraft_id)!;
    flight.seconds++;
    flight.phase++;
    if (mission.scenario === "low_battery" && flight.seconds === scenarioSeconds)
      aircraft.battery = 19;
    if (!["returning", "landing"].includes(mission.state)) {
      if (aircraft.battery! < 20) {
        mission.outcome = "aborted";
        this.sendHome(entry, "Low battery: virtual return-to-home");
      } else if (flight.seconds === scenarioSeconds && mission.scenario !== "nominal") {
        mission.outcome = "aborted";
        if (holds.includes(mission.scenario)) return this.hold(entry);
        this.sendHome(entry, `${mission.scenario}: virtual return-to-home`);
      }
    }
    const { plan } = mission;
    const leg = mission.state === "returning" ? flight.homeSeconds! : legSeconds(plan);
    const total = phaseSeconds * 3 + legSeconds(plan) * 2;
    const altitude = plan.altitude_m!;
    const climbed = Math.min(1, flight.phase / phaseSeconds);
    const altitudes: Record<string, number> = {
      taking_off: altitude * climbed,
      delivering: 6,
      landing: altitude * (1 - climbed),
    };
    const cruising = mission.state === "outbound" || mission.state === "returning";
    const { position, heading } = cruising
      ? pathPosition(
          mission.state === "returning" ? flight.home! : plan.waypoints!,
          flight.phase / leg,
          mission.origin,
        )
      : {
          position:
            mission.state === "delivering" ? plan.waypoints!.at(-1)! : mission.origin,
          heading: mission.last_telemetry.heading ?? 0,
        };
    aircraft.battery = Math.max(0, aircraft.battery! - plan.energy_percent! / total);
    this.record(entry, {
      seq: flight.seconds,
      mode: "simulation",
      simulation_seconds: flight.seconds,
      position,
      altitude_m: Number((altitudes[mission.state] ?? altitude).toFixed(1)),
      ground_speed_mps: cruising ? 10 : 0,
      heading: Number(heading.toFixed(1)),
      battery_percent: Number(aircraft.battery.toFixed(3)),
      remaining_endurance_min: Number(((aircraft.endurance! * aircraft.battery) / 100).toFixed(1)),
      flight_mode: mission.state,
      motor_health: "illustrative-nominal",
      connectivity:
        mission.scenario === "communication_loss" && flight.seconds >= scenarioSeconds
          ? "simulated-link-lost"
          : "simulated",
      payload_state: mission.delivered ? "delivered" : "aboard",
      progress_percent: Math.min(99, Math.round((flight.seconds / total) * 100)),
    });
    if (flight.phase < (cruising ? leg : phaseSeconds)) return;
    const checkpoint = "Deterministic simulation checkpoint";
    if (mission.state === "taking_off") this.move(entry, "outbound", checkpoint);
    else if (mission.state === "outbound") this.move(entry, "delivering", checkpoint);
    else if (mission.state === "delivering") {
      mission.delivered = true;
      this.sendHome(entry, checkpoint);
    } else if (mission.state === "returning") this.move(entry, "landing", checkpoint);
    else this.land(entry, aircraft, checkpoint);
  }

  private land(entry: Entry, aircraft: Aircraft, reason: string) {
    const { mission } = entry;
    this.release(aircraft);
    Object.assign(mission.last_telemetry, {
      progress_percent: 100,
      altitude_m: 0,
      flight_mode: mission.outcome ?? "completed",
      payload_state: mission.delivered ? "delivered" : "returned",
    });
    this.move(entry, mission.outcome ?? "completed", reason);
    // Only the rota's own flight starts the next one. A delivery the visitor flies
    // neither adds a second chain of sample flights nor holds up the first.
    if (entry === this.rotaFlight)
      this.nextSampleAt = this.clock + pauseBetweenFlights;
  }

  private hold(entry: Entry) {
    const { mission, flight } = entry;
    flight.held = { state: mission.state, phase: flight.phase - 1 };
    this.record(entry, {
      ...(mission.last_telemetry as Sample),
      seq: flight.seconds,
      simulation_seconds: flight.seconds,
      ground_speed_mps: 0,
      flight_mode: "paused",
      motor_health:
        mission.scenario === "aircraft_fault" ? "simulated-fault" : "illustrative-nominal",
    });
    this.move(entry, "paused", `${mission.scenario}: simulation held for operator recovery`);
  }

  private record(entry: Entry, sample: Sample) {
    const stored = { ...sample, recorded_at: this.clock };
    entry.mission.tick = Math.floor(sample.seq / 5);
    entry.mission.last_telemetry = stored;
    entry.telemetry.push(stored);
    if (entry.telemetry.length > retainedSamples) entry.telemetry.shift();
  }

  private launchSample(entry: Entry, preferred: string) {
    const { mission } = entry;
    const command = (action: string, options = {}) =>
      this.commandMission(mission.id, mission.revision, action, options);
    // The visitor may be using or have changed the preferred aircraft. Another one of
    // the sample fleet can fly instead, never an aircraft the visitor registered.
    const candidates = [preferred, ...fleet.map((item) => item.id)];
    for (const aircraft_id of candidates) {
      try {
        command("plan", { aircraft_id });
        break;
      } catch {
        // Busy, changed or low on battery: try the next one.
      }
    }
    command("validate");
    command("authorize");
    command("launch");
  }

  private startNextSample() {
    const item = rota[this.turn++ % rota.length];
    const preferred = this.free().find((candidate) => candidate.id === item.aircraft);
    if (preferred && preferred.battery! < 60) {
      preferred.battery = 100;
      preferred.revision++;
    }
    this.nextSampleAt = Infinity;
    const entry = this.add(this.request(item), true);
    try {
      this.launchSample(entry, item.aircraft);
      this.rotaFlight = entry;
    } catch {
      // Nothing suitable is free: leave no half-planned sample behind, try again soon.
      this.release(this.aircraft.find((a) => a.active_mission_id === entry.mission.id));
      this.entries.splice(this.entries.indexOf(entry), 1);
      this.nextSampleAt = this.clock + 15;
    }
  }
}

/** The same deterministic summary the product gives when no AI provider is connected. */
export function operationalSummary({ aircraft, missions, counts }: Operations) {
  const low = aircraft.filter((item) => item.battery !== null && item.battery < 30);
  const held = missions.filter((mission) => mission.state === "paused").length;
  const states = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  return [
    `Simulation scope: ${aircraft.length} aircraft; ${missions.length} deliveries.`,
    states.map(([state, count]) => `${state}: ${count}`).join("; ") + ".",
    low.length
      ? `Inspect low battery aircraft: ${low.map((item) => item.name).join(", ")}.`
      : "No aircraft below the 30% advisory threshold.",
    held &&
      `${held} simulation(s) held: inspect mission events before an operator requests recovery.`,
    "Planning uses deterministic payload, battery, virtual geofence and restriction checks. These observations do not establish real flight capability.",
  ]
    .filter(Boolean)
    .join(" ");
}
