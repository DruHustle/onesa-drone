// Answers the console's requests from the sample workspace in this page. Reached only
// through api.ts and operationsStream.ts while the page address is the demo address.
// There is no network call in this folder, and anything not listed asks for an account.
import { APIError } from "../api.ts";
import { AccountNeededError } from "../demoPage.ts";
import type { StreamStatus } from "../operationsStream.ts";
import type { Operations, Preferences, User } from "../types";
import { policy, RuleError } from "./planner.ts";
import { scenarios } from "./sampleData.ts";
import { DemoWorld, operationalSummary } from "./world.ts";

const seconds = () => Date.now() / 1000;
const world = new DemoWorld(seconds());

const visitor: User = {
  id: "demo-visitor",
  email: "Demo visitor",
  role: "operator",
  tenant_id: "demo-workspace",
  csrf: "",
};
const preferences: Preferences = {
  currency: "EUR",
  units: "metric",
  language: "en",
  region: "illustrative-campus",
  virtual_radius_m: policy.radius_m,
  wind_mps: policy.wind_mps,
  reserve_percent: policy.reserve_percent,
  altitude_m: policy.altitude_m,
};

type Body = Record<string, any>;
type Route = [method: string, path: RegExp, answer: (id: string, body: Body, query: URLSearchParams) => unknown];
const routes: Route[] = [
  ["GET", /^\/auth\/me$/, () => visitor],
  ["GET", /^\/operations$/, () => world.snapshot(seconds())],
  ["GET", /^\/settings$/, () => preferences],
  ["GET", /^\/scenarios$/, () => scenarios],
  ["GET", /^\/dispatch\/preview$/, () => world.dispatch()],
  ["GET", /^\/missions\/([\w-]+)\/history$/, (id) => world.history(id)],
  // The demo has no tracking server, so it hands out no tracking link.
  ["POST", /^\/missions$/, (_, body) => ({ mission: world.createMission(body as any), tracking_token: "" })],
  ["POST", /^\/missions\/([\w-]+)\/commands$/, (id, body) => world.commandMission(id, body.revision, body.action, body)],
  ["POST", /^\/aircraft$/, (_, body) => world.registerAircraft(body as any)],
  ["PUT", /^\/aircraft\/([\w-]+)$/, (id, body, query) => world.editAircraft(id, Number(query.get("revision")), body as any)],
  ["POST", /^\/aircraft\/([\w-]+)\/commands$/, (id, body) => world.commandAircraft(id, body.revision, body.action, body.note ?? "")],
  ["POST", /^\/assistant$/, () => ({
    answer: operationalSummary(world.snapshot()),
    source: "deterministic-operational-summary",
    provider_status: "not-configured",
  })],
];

export async function demoApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const [name, query] = path.split("?");
  for (const [verb, pattern, answer] of routes) {
    const match = verb === method && pattern.exec(name);
    if (!match) continue;
    world.advance(seconds());
    try {
      return answer(match[1], structuredClone(body ?? {}) as Body, new URLSearchParams(query)) as T;
    } catch (error) {
      if (error instanceof RuleError) throw new APIError(422, error.message);
      throw error;
    }
  }
  throw new AccountNeededError(
    path === "/flight-plans/preview"
      ? "Reading your own flight plan files happens in your workspace, so it needs an account."
      : undefined,
  );
}

export function subscribeToDemo(
  onSnapshot: (value: Operations) => void,
  onStatus: (status: StreamStatus) => void,
) {
  const send = () => {
    world.advance(seconds());
    onSnapshot(world.snapshot(seconds()));
  };
  send();
  onStatus("receiving");
  const timer = setInterval(send, 1000);
  return () => clearInterval(timer);
}
