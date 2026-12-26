import { expect, test } from "@playwright/test";

test("a large fleet shows a short alert list and the way to the rest", async ({ page }) => {
  // Synthetic session and records; the stream stays quiet.
  const aircraft = Array.from({ length: 20 }, (_, index) => ({
    id: `sim-${index}`,
    name: `Test quad ${index + 1}`,
    model: "Test",
    manufacturer: "Test",
    category: "multirotor",
    status: "available",
    battery: index === 1 ? 28 : 12,
    capacity: 2,
    endurance: 30,
    firmware: "simulation",
    connectivity: "simulated",
    active_mission_id: null,
    revision: 1,
    maintenance: [],
  }));
  await page.addInitScript(() => {
    class QuietStream extends EventTarget {
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: QuietStream });
  });
  await page.route("**/api/v1/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      "/api/v1/auth/me": {
        id: "operator",
        tenant_id: "demo",
        email: "operator@example.test",
        role: "operator",
        csrf: "synthetic",
      },
      "/api/v1/settings": {
        currency: "EUR",
        units: "metric",
        language: "en",
        region: "synthetic-campus",
        reserve_percent: 25,
      },
      "/api/v1/operations": {
        aircraft,
        missions: [],
        counts: {},
        mode: "simulation",
        at: 1,
        truncated: { aircraft: false, missions: false },
      },
    };
    return route.fulfill({ json: answers[pathname] ?? {} });
  });
  await page.goto("/console");
  const alerts = page.locator(".condition-alert");
  await expect(alerts).toHaveCount(6);
  await expect(alerts.nth(0)).toContainText("Test quad 1 is at 12%, too low for the 25% reserve.");
  await expect(alerts.nth(1)).toContainText("Test quad 2 is at 28%, close to the 25% reserve. Recharge soon.");
  await expect(alerts.last()).toContainText("15 more need attention.");
  await alerts.last().getByRole("button", { name: "Open Fleet health" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Fleet health" })).toBeVisible();
});
