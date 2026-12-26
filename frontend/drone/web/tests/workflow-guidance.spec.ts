import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Workflow guidance with synthetic API responses only. No backend, WebGL,
// hosted service or physical-flight claim is involved.
type Operations = {
  aircraft: unknown[];
  missions: unknown[];
  counts: Record<string, number>;
  mode: string;
  at: number;
  truncated: { aircraft: boolean; missions: boolean };
};
const empty = (): Operations => ({
  aircraft: [],
  missions: [],
  counts: {},
  mode: "simulation",
  at: Date.now() / 1000,
  truncated: { aircraft: false, missions: false },
});
const aircraft = {
  id: "guide-aircraft",
  name: "SIM-GUIDE",
  model: "Reference",
  manufacturer: "Synthetic",
  category: "multirotor",
  status: "available",
  battery: 100,
  capacity: 4,
  endurance: 35,
  firmware: "sim-1.0",
  connectivity: "simulated",
  active_mission_id: null,
  revision: 1,
  maintenance: [],
};
const mission = (state: string, extra: Record<string, unknown> = {}) => ({
  id: "guide-mission",
  label: "Guided parcel",
  aircraft_id: null,
  package_weight: 1.2,
  package_kind: "standard",
  state,
  scenario: "nominal",
  tick: 0,
  revision: 2,
  created_at: 1,
  scheduled_at: null,
  authorized_until: null,
  delivered: false,
  outcome: null,
  origin: { lat: 52.52, lon: 13.405 },
  destination: { lat: 52.523, lon: 13.411 },
  plan: {},
  last_telemetry: {},
  ...extra,
});

async function workspace(
  page: Page,
  operations: () => Operations,
  role = "operator",
) {
  const unexpected: string[] = [];
  await page.addInitScript(() => {
    class QuietStream extends EventTarget {
      onerror = null;
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: QuietStream });
    const nativeContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      if (["webgl", "webgl2", "experimental-webgl"].includes(kind)) return null;
      return Reflect.apply(nativeContext, this, [kind, ...args]);
    } as typeof nativeContext;
  });
  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== "GET") {
      unexpected.push(pathname);
      return route.fulfill({ status: 503, json: { detail: "No writes in this test" } });
    }
    if (pathname.endsWith("/auth/me"))
      return route.fulfill({
        json: {
          id: "guide-user",
          tenant_id: "guide-tenant",
          email: "guide@example.test",
          role,
          csrf: "synthetic",
        },
      });
    if (pathname.endsWith("/settings"))
      return route.fulfill({
        json: { currency: "EUR", units: "metric", language: "en", region: "guide-campus" },
      });
    if (pathname.endsWith("/operations")) return route.fulfill({ json: operations() });
    if (pathname.endsWith("/history"))
      return route.fulfill({
        json: { events: [], telemetry: [], retention_samples: 600 },
      });
    unexpected.push(pathname);
    return route.fulfill({ status: 404, json: { detail: "Not in this test" } });
  });
  return unexpected;
}

for (const width of [375, 1440]) {
  test(`${width}: an empty workspace is guided to its first delivery`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let state = empty();
    const unexpected = await workspace(page, () => state);
    await page.goto("/");
    const guide = page.getByRole("region", {
      name: "Your first simulated delivery",
    });
    await expect(guide).toBeVisible();
    const steps = guide.getByRole("listitem");
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(0).getByRole("button", { name: "Register aircraft" })).toBeVisible();
    // The fleet panel's empty state offers the same next step.
    await expect(
      page.locator(".empty").getByRole("button", { name: "Register aircraft" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    await steps.nth(0).getByRole("button", { name: "Register aircraft" }).click();
    await expect(page.getByRole("dialog", { name: "Register simulated aircraft" })).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();

    state = { ...empty(), aircraft: [aircraft] };
    await page.reload();
    await expect(steps.nth(0)).toContainText("Done");
    await expect(steps.nth(1).getByRole("button", { name: "New delivery" })).toBeVisible();

    state = { ...empty(), aircraft: [aircraft], missions: [mission("requested")] };
    await page.reload();
    await guide.getByRole("button", { name: "Open Mission control" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Mission control" })).toBeVisible();
    await expect(page.locator(".next-step")).toHaveText(
      "Next: choose a route, then plan and assign an aircraft.",
    );

    state = {
      ...empty(),
      aircraft: [aircraft],
      missions: [mission("completed", { delivered: true })],
    };
    await page.reload();
    await expect(guide).toHaveCount(0);
    expect(unexpected).toEqual([]);
  });
}

test("the mission shows where it is in the lifecycle and what comes next", async ({
  page,
}) => {
  const authorizedUntil = Date.now() / 1000 + 240;
  await workspace(page, () => ({
    ...empty(),
    aircraft: [aircraft],
    missions: [mission("authorized", { authorized_until: authorizedUntil, aircraft_id: aircraft.id })],
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Mission control", exact: true }).click();
  const progress = page.getByRole("list", { name: "Mission progress" });
  await expect(progress.getByRole("listitem")).toContainText([
    "Requested (done)",
    "Planned (done)",
    "Preflight passed (done)",
    "Authorized (current step)",
    "In flight",
    "Finished",
  ]);
  await expect(progress.locator('[aria-current="step"]')).toContainText("Authorized");
  await expect(page.locator(".next-step")).toContainText("Next: launch before");
  await expect(page.getByRole("button", { name: "Launch simulation" })).toBeVisible();
});

test("viewers learn who can act instead of meeting a dead end", async ({ page }) => {
  await workspace(page, () => ({ ...empty(), missions: [mission("planned")] }), "viewer");
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "Your first simulated delivery" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Mission control", exact: true }).click();
  await expect(page.locator(".next-step")).toContainText("An operator can take this step.");
  await expect(page.getByRole("button", { name: "Validate preflight" })).toHaveCount(0);
});

test("an expired tracking link tells the recipient what to do", async ({ page }) => {
  const operatorRequests: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith("/api/v1/tracking/"))
      return route.fulfill({ status: 404, json: { detail: "Tracking link not found or expired" } });
    operatorRequests.push(pathname);
    return route.fulfill({ status: 401, json: { detail: "Operator session required" } });
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/track/expired-synthetic-token");
  await expect(
    page.getByRole("heading", { level: 1, name: "This tracking link isn't working." }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Ask the person who sent it for a new link.");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page).toHaveTitle("Delivery tracking · Onesa Drone");
  const help = page.getByRole("navigation", { name: "Help and legal" });
  await expect(help.getByRole("link", { name: "Imprint" })).toHaveAttribute(
    "href",
    "https://onesa.eu/en/impressum",
  );
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);
  expect(operatorRequests).toEqual([]);
});

test("an expected account state is explained without an error alarm", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/auth/config"))
      return route.fulfill({ json: { shared_account: true } });
    return route.fulfill({ status: 401, json: { detail: "Sign in required" } });
  });
  await page.goto("/?account_error=application_access_required");
  await expect(page.getByRole("status")).toContainText(
    "doesn't have Drone access yet. Ask your Onesa administrator",
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Sign in with Onesa" })).toBeEnabled();
  const secondary = page.locator(".identity-secondary");
  await expect(secondary.getByRole("link")).toHaveText([
    "Create an Onesa account",
    "Request administrator access",
    "Explore the demo first",
  ]);
  await expect(secondary.getByRole("link").last()).toHaveAttribute("href", "/demo");
  const boxes = await secondary.getByRole("link").evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().height),
  );
  for (const height of boxes) expect(height).toBeGreaterThanOrEqual(44);
});
