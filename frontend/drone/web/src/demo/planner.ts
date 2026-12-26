// The simulator's published planning rules, for the demo only: the same visibility
// graph, energy estimate, launch checks and dispatch order as the Python planner in
// autonomy/. Everything is synthetic. It holds no aviation data and no flight physics.
import type { Aircraft, DispatchPreview, Mission, Plan, Point } from "../types";

type XY = [number, number];
type Zone = { x: number; y: number; radius: number; label: string };

export const policy = {
  radius_m: 3000,
  wind_mps: 5,
  max_wind_mps: 10,
  reserve_percent: 25,
  altitude_m: 60,
} as const;
export const zones: Zone[] = [
  { x: 120, y: 100, radius: 55, label: "Illustrative restricted campus area" },
];
const turnaroundSeconds = 60;
const metresPerDegree = 111320;

/** A planning or safety rule refused the request. The message is shown as it is. */
export class RuleError extends Error {}

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const eastScale = (home: Point) =>
  metresPerDegree * Math.cos((home.lat * Math.PI) / 180);
export const toXY = (point: Point, home: Point): XY => [
  (point.lon - home.lon) * eastScale(home),
  (point.lat - home.lat) * metresPerDegree,
];
export const toPoint = ([x, y]: XY, home: Point): Point => ({
  lat: home.lat + y / metresPerDegree,
  lon: home.lon + x / eastScale(home),
});
const between = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function segmentClear(a: XY, b: XY, clearance = 20) {
  return zones.every((zone) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const along =
      dx || dy
        ? ((zone.x - a[0]) * dx + (zone.y - a[1]) * dy) / (dx * dx + dy * dy)
        : 0;
    const t = Math.max(0, Math.min(1, along));
    return (
      Math.hypot(a[0] + t * dx - zone.x, a[1] + t * dy - zone.y) >
      zone.radius + clearance
    );
  });
}

function shortestPath(nodes: XY[], excluded: Set<number>, excludeDirect = false) {
  const costs = new Map([[0, 0]]);
  const previous = new Map<number, number>();
  const open = new Set([0]);
  while (open.size) {
    const current = [...open].reduce((best, node) =>
      costs.get(node)! < costs.get(best)! ? node : best,
    );
    open.delete(current);
    if (current === 1) {
      const route = [1];
      while (route[0] !== 0) route.unshift(previous.get(route[0])!);
      return { route, metres: costs.get(1)! };
    }
    nodes.forEach((node, index) => {
      if (
        index === current ||
        excluded.has(index) ||
        (excludeDirect && current + index === 1) ||
        Math.hypot(...node) > policy.radius_m ||
        !segmentClear(nodes[current], node)
      )
        return;
      const cost = costs.get(current)! + between(nodes[current], node);
      if (cost < (costs.get(index) ?? Infinity)) {
        costs.set(index, cost);
        previous.set(index, current);
        open.add(index);
      }
    });
  }
  return null;
}

/** Seconds flown on one leg: 10 m/s in whole five-second steps, at least twenty. */
export const legSeconds = (plan: Plan) =>
  Math.max(4, Math.ceil(plan.distance_m! / 2 / 50)) * 5;

export function planRoute(
  home: Point,
  destination: Point,
  aircraft: Aircraft,
  weight: number,
  routeIndex = 0,
): Plan {
  if (aircraft.battery === null || !aircraft.capacity || !aircraft.endurance)
    throw new RuleError(
      "Aircraft battery, capacity or endurance observation is unavailable",
    );
  const end = toXY(destination, home);
  const length = Math.hypot(...end);
  if (length < 20)
    throw new RuleError("Destination must be at least 20 m from home");
  if (length > policy.radius_m)
    throw new RuleError("Outside virtual operating radius");
  if (weight > aircraft.capacity)
    throw new RuleError("Payload exceeds illustrative aircraft capacity");
  if (aircraft.category === "fixed-wing")
    throw new RuleError(
      "Fixed-wing delivery requires a qualified runway model; viewer only",
    );
  const nodes: XY[] = [[0, 0], end];
  for (const zone of zones) {
    // Circumscribed polygon edges keep clearance around the circular restriction.
    const radius = (zone.radius + 22) / Math.cos(Math.PI / 8);
    for (let k = 0; k < 8; k++)
      nodes.push([
        zone.x + Math.cos((k * Math.PI) / 4) * radius,
        zone.y + Math.sin((k * Math.PI) / 4) * radius,
      ]);
  }
  const offset = Math.min(350, Math.max(80, length * 0.35));
  for (const sign of [-1, 1])
    nodes.push([
      end[0] / 2 + ((sign * -end[1]) / length) * offset,
      end[1] / 2 + ((sign * end[0]) / length) * offset,
    ]);
  const primary = shortestPath(nodes, new Set());
  if (!primary)
    throw new RuleError("No route satisfies virtual restricted-zone clearance");
  const paths = [primary];
  const excluded = new Set(primary.route.slice(1, -1));
  for (let i = 0; i < 2; i++) {
    const alternate = shortestPath(nodes, excluded, true);
    if (!alternate) break;
    paths.push(alternate);
    alternate.route.slice(1, -1).forEach((node) => excluded.add(node));
  }
  const options: NonNullable<Plan["alternatives"]> = [];
  for (const { route, metres } of paths.sort((a, b) => a.metres - b.metres)) {
    const minutes = (2 * Math.max(4, Math.ceil(metres / 50)) * 5 + 45) / 60;
    const energy =
      (minutes / aircraft.endurance) *
      100 *
      (1 + (weight / aircraft.capacity) * 0.3);
    if (energy + policy.reserve_percent > aircraft.battery) continue;
    options.push({
      route_index: options.length,
      waypoints: route.map((node) => toPoint(nodes[node], home)),
      distance_m: round(metres * 2, 1),
      duration_min: round(minutes, 2),
      energy_percent: round(energy, 2),
    });
  }
  if (!options.length)
    throw new RuleError(
      "Insufficient estimated energy including return and reserve",
    );
  const chosen = options[routeIndex];
  if (!chosen)
    throw new RuleError(
      "Requested alternative route is unavailable under current constraints",
    );
  return {
    ...chosen,
    alternatives: options,
    reserve_percent: policy.reserve_percent,
    altitude_m: policy.altitude_m,
    zones,
    algorithm: "visibility-graph-dijkstra-v2",
    advisories: [
      "Synthetic zones and weather; no authoritative airspace or aviation clearance.",
    ],
  };
}

/** The checks that run at preflight and again at launch. */
export function launchIssues(mission: Mission, aircraft: Aircraft, now: number) {
  const issues: string[] = [];
  const { plan } = mission;
  if (aircraft.status !== "available") issues.push("Aircraft is unavailable");
  if (mission.package_weight > (aircraft.capacity ?? 0))
    issues.push("Payload exceeds capacity");
  if ((aircraft.battery ?? 0) < plan.energy_percent! + plan.reserve_percent!)
    issues.push("Battery reserve check failed");
  if (mission.scheduled_at && mission.scheduled_at > now)
    issues.push("Scheduled launch time has not arrived");
  const points = plan.waypoints!.map((point) => toXY(point, mission.origin));
  if (points.slice(1).some((point, i) => !segmentClear(points[i], point)))
    issues.push("Route violates virtual restricted-zone policy");
  if (points.some((point) => Math.hypot(...point) > policy.radius_m))
    issues.push("Virtual geofence check failed");
  return issues;
}

/** Position and heading at a fraction of a path given as points. */
export function pathPosition(points: Point[], fraction: number, home: Point) {
  const nodes = points.map((point) => toXY(point, home));
  const lengths = nodes.slice(1).map((node, i) => between(nodes[i], node));
  let remaining =
    Math.max(0, Math.min(1, fraction)) * lengths.reduce((a, b) => a + b, 0);
  let passed = 0;
  for (const length of lengths) {
    const [a, b] = [nodes[passed], nodes[passed + 1]];
    if (remaining <= length || passed === lengths.length - 1) {
      const t = length ? Math.min(1, remaining / length) : 0;
      return {
        position: toPoint([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], home),
        heading:
          ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360,
        passed,
      };
    }
    remaining -= length;
    passed++;
  }
  return { position: points[0], heading: 0, passed: 0 };
}

export const pathMetres = (points: Point[], home: Point) =>
  points
    .slice(1)
    .reduce(
      (sum, point, i) => sum + between(toXY(points[i], home), toXY(point, home)),
      0,
    );

/** Suggested order of independent round trips. It reserves nothing. */
export function dispatchPreview(
  requests: Mission[],
  aircraft: Aircraft[],
  now: number,
): DispatchPreview {
  const waiting = new Map(requests.map((mission) => [mission.id, mission]));
  const reasons = new Map<string, Set<string>>();
  const plans = new Map<string, Plan>();
  for (const mission of requests) {
    reasons.set(mission.id, new Set());
    for (const candidate of aircraft)
      try {
        plans.set(
          `${mission.id} ${candidate.id}`,
          planRoute(
            mission.origin,
            mission.destination,
            candidate,
            mission.package_weight,
          ),
        );
      } catch (error) {
        reasons.get(mission.id)!.add((error as Error).message);
      }
  }
  const slots = new Map(
    aircraft.map((a) => [
      a.id,
      { a, ready: now, battery: a.battery ?? 0, depot: null as Point | null, prior: null as string | null },
    ]),
  );
  const entries: DispatchPreview["entries"] = [];
  for (;;) {
    let best: { start: number; end: number; mission: Mission; id: string; plan: Plan } | null = null;
    for (const mission of waiting.values())
      for (const [id, slot] of slots) {
        const plan = plans.get(`${mission.id} ${id}`);
        if (!plan || plan.energy_percent! + policy.reserve_percent > slot.battery)
          continue;
        // Every round trip returns to its own origin: no invented repositioning.
        if (slot.depot && Math.hypot(...toXY(mission.origin, slot.depot)) > 0.1)
          continue;
        const start = Math.max(slot.ready, mission.scheduled_at ?? now);
        const end = start + plan.duration_min! * 60;
        if (!best || start < best.start || (start === best.start && end < best.end))
          best = { start, end, mission, id, plan };
      }
    if (!best) break;
    const { start, end, mission, id, plan } = best;
    const slot = slots.get(id)!;
    waiting.delete(mission.id);
    slot.battery = round(slot.battery - plan.energy_percent!, 2);
    entries.push({
      mission_id: mission.id,
      mission_revision: mission.revision,
      label: mission.label,
      aircraft_id: id,
      aircraft_name: slot.a.name,
      predecessor_id: slot.prior,
      estimated_start: start,
      estimated_end: end,
      estimated_battery_after: slot.battery,
    });
    Object.assign(slot, {
      depot: mission.origin,
      prior: mission.id,
      ready: end + turnaroundSeconds,
    });
  }
  return {
    at: now,
    notice:
      "Preview reserves nothing. Each mission still needs a fresh plan, preflight and explicit authorization.",
    entries,
    unassigned: [...waiting.values()].map((mission) => ({
      mission_id: mission.id,
      label: mission.label,
      reason: [...plans.keys()].some((key) => key.startsWith(mission.id + " "))
        ? "No remaining battery/depot-compatible slot; recharge and repositioning are not scheduled"
        : [...reasons.get(mission.id)!].sort().join("; ") || "No available aircraft",
    })),
    truncated: { missions: false, aircraft: false },
  };
}
