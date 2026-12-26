import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Every test runs without a session. Any API request, cookie or stored value fails it.
let sent: string[];
test.beforeEach(async ({ page }) => {
  sent = [];
  await page.route("**/api/**", (route) => {
    sent.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.abort();
  });
});

async function leavesNoTrace(page: Page) {
  expect(sent).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
}
async function isAccessibleInBothThemes(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    // Load the page in each theme: right after a switch, axe can read the old colors.
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.reload();
    await expect(page.getByRole("button", { name: "+ New delivery" })).toBeVisible();
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations,
    ).toEqual([]);
  }
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("a visitor opens the demo from the first page and watches a flight without an account", async ({ page }) => {
  await page.goto("/explore");
  await page.getByRole("link", { name: "Explore the demo", exact: true }).click();
  await expect(page).toHaveURL(/\/demo$/);
  await expect(page.getByRole("heading", { level: 1, name: "Mission overview" })).toBeVisible();
  await expect(page).toHaveTitle("Dashboard · Onesa Drone demo");

  const bar = page.getByRole("complementary", { name: "Demo" });
  await expect(bar).toContainText("Demo with sample data");
  await expect(bar.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/console");
  await expect(bar.getByRole("link", { name: "Back to start" })).toHaveAttribute("href", "/explore");
  await expect(page.getByText("SIMULATION ONLY", { exact: true })).toBeVisible();

  // The fleet list leads, one aircraft is flying and one is held back by its reserve.
  const rows = page.locator(".fleet-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "SIM-01 Kestrel" })).toContainText(/Outbound|Delivering/);
  await expect(rows.filter({ hasText: "SIM-03 Heron" })).toContainText("Low reserve");
  const progress = async () =>
    Number(/· (\d+)%/.exec(await rows.filter({ hasText: "SIM-01 Kestrel" }).innerText())?.[1]);
  const before = await progress();
  await expect.poll(progress, { timeout: 20_000 }).toBeGreaterThan(before);

  // Nothing about accounts, administration or service set-up is offered.
  for (const name of ["Administration", "Cybersecurity", "Infrastructure monitor", "Sign out"])
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  await leavesNoTrace(page);
});

test("demo screens have their own address and survive a reload", async ({ page }) => {
  await page.goto("/demo?view=route");
  await expect(page.getByRole("heading", { level: 1, name: "Route planning" })).toBeVisible();
  await page.getByRole("button", { name: "Build dispatch preview" }).click();
  await expect(page.locator(".dispatch-order li")).toHaveCount(2);

  await page.getByRole("button", { name: "Live telemetry", exact: true }).click();
  await expect(page).toHaveURL(/\/demo\?view=telemetry$/);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Live telemetry" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/console?view=telemetry");

  // A finished sample delivery can be replayed.
  await page.getByRole("button", { name: /Calibration kit to North Lab/ }).click();
  await page.getByRole("button", { name: "Play recorded telemetry" }).click();
  await expect(page.getByRole("heading", { name: "Historical replay" })).toBeVisible();

  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
  await leavesNoTrace(page);
});

test("changes work in the tab: recharge, request a delivery and fly it", async ({ page }) => {
  await page.goto("/demo?view=fleet");
  const heron = page.locator("article").filter({ hasText: "SIM-03 Heron" });
  await expect(heron).toContainText("17.3%");
  await heron.getByRole("button", { name: /^Recharge/ }).click();
  await expect(heron).toContainText("100.0%");

  await page.getByRole("button", { name: "+ New delivery" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Delivery reference").fill("Seed trays to Rooftop 2");
  await form.getByRole("button", { name: "Register delivery" }).click();
  await expect(form).toHaveCount(0);
  await page.getByRole("button", { name: "Delivery management", exact: true }).click();
  await page.getByRole("button", { name: /Seed trays to Rooftop 2/ }).first().click();
  for (const step of ["Plan & assign", "Validate preflight", "Authorize simulation", "Launch simulation"])
    await page.locator(".mission-detail").getByRole("button", { name: step }).click();
  await expect(page.locator(".mission-detail .badge").first()).toContainText(/Taking off|Outbound/);

  // The sample workspace is this tab's alone: a reload starts it afresh.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Seed trays to Rooftop 2")).toHaveCount(0);
  await leavesNoTrace(page);
});

// The first sample flight lands about three minutes after it was launched.
async function untilTheNextFlight(page: Page, status: () => Promise<string>) {
  await page.clock.fastForward("03:00");
  await expect
    .poll(async () => {
      await page.clock.fastForward("00:05");
      return status();
    }, { timeout: 30_000 })
    .toMatch(/Taking off|Outbound/i);
}
const chosenMission = (page: Page) =>
  page.getByLabel("Selected mission").evaluate((element) => {
    const select = element as HTMLSelectElement;
    return select.options[select.selectedIndex].text;
  });

test("a mission that lands while the overview is open does not come back on the next page", async ({ page }) => {
  await page.clock.install();
  await page.goto("/demo");
  const rows = page.locator(".fleet-row");
  // The visitor picks the flight, so the overview starts from a chosen mission.
  const first = rows.filter({ hasText: "SIM-01 Kestrel" });
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  const second = rows.filter({ hasText: "SIM-02" });
  await untilTheNextFlight(page, () => second.innerText());
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(second).toContainText("Replacement filters to Greenhouse");

  await page.getByRole("button", { name: /^Open simulator/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "3D simulator" })).toBeVisible();
  await expect.poll(() => chosenMission(page)).toMatch(/^Replacement filters to Greenhouse · /);
  await page.getByRole("button", { name: "Mission control", exact: true }).click();
  await expect(page.locator(".mission-detail h2").first()).toHaveText("Replacement filters to Greenhouse");
  await leavesNoTrace(page);
});

test("a page opened directly keeps its mission and commands when another flight starts", async ({ page }) => {
  await page.clock.install();
  await page.goto("/demo?view=simulation");
  await expect.poll(() => chosenMission(page)).toMatch(/^Lab samples to Rooftop 7 · /);
  const next = page.getByLabel("Selected mission").locator("option", {
    hasText: "Replacement filters to Greenhouse",
  });
  await untilTheNextFlight(page, async () => (await next.count()) ? next.innerText() : "");
  expect(await chosenMission(page)).toMatch(/^Lab samples to Rooftop 7 · completed$/);

  // The panel with the command buttons still belongs to the same mission: a finished
  // one offers no command, although another flight could now be aborted.
  await page.getByRole("button", { name: "Mission control", exact: true }).click();
  const detail = page.locator(".mission-detail");
  await expect(detail.locator("h2").first()).toHaveText("Lab samples to Rooftop 7");
  await expect(detail.getByRole("button", { name: /Abort|Cancel/ })).toHaveCount(0);
  await leavesNoTrace(page);
});

test("the demo bar never covers the control that has the focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/demo");
  await expect(page.locator(".fleet-row")).toHaveCount(4);
  await page.locator("main button").last().focus();
  // Backwards from the end of the page, so every control comes in from above.
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press("Shift+Tab");
    const covered = await page.evaluate(() => {
      const bar = document.querySelector(".demo-bar")!;
      const control = document.activeElement!;
      if (control === document.body || bar.contains(control)) return null;
      const gap = control.getBoundingClientRect().top - bar.getBoundingClientRect().bottom;
      return gap < 0 ? `${control.textContent?.trim()}: ${gap}` : "";
    });
    if (covered === null) break;
    expect(covered).toBe("");
  }
});

test("what needs an account says so and offers the way in", async ({ page }) => {
  await page.goto("/demo");
  await page.getByRole("button", { name: "Flight plans", exact: true }).click();
  await page.getByRole("button", { name: "Preview flight plan" }).click();
  const dialog = page.getByRole("dialog", { name: "Continue with an account" });
  await expect(dialog).toContainText("needs an account");
  await expect(dialog.getByRole("link", { name: "Create an Onesa account" })).toHaveAttribute(
    "href", "https://account.onesa.eu/register?product=drone&platform=web&audience=user",
  );
  await dialog.getByRole("button", { name: "Stay in the demo" }).click();
  await expect(dialog).toHaveCount(0);
  await leavesNoTrace(page);

  await page.unroute("**/api/**");
  await page.getByRole("complementary", { name: "Demo" }).getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/console$/);
  await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible();
  await expect(page.getByText("Demo with sample data")).toHaveCount(0);
});

for (const width of [390, 320]) {
  test(`the demo stays usable and accessible on a ${width}px phone`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo");
    await expect(page.locator(".fleet-row")).toHaveCount(4);
    const bar = page.getByRole("complementary", { name: "Demo" });
    for (const name of [null, "Mission control", "Route planning", "Aircraft"]) {
      if (name) {
        await page.getByRole("button", { name: "Toggle navigation" }).click();
        await page.getByRole("button", { name, exact: true }).click();
        await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      }
      expect(await fits(page), name ?? "Dashboard").toBe(true);
      await page.evaluate(() => scrollTo(0, 600));
      await expect(bar.getByText("Demo with sample data")).toBeInViewport();
      await expect(bar.getByRole("link", { name: "Sign in" })).toBeInViewport();
      await page.evaluate(() => scrollTo(0, 0));
    }
    await isAccessibleInBothThemes(page);
    await leavesNoTrace(page);
  });
}

test("the demo overview is accessible on a desktop, by keyboard too", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 820 });
  await page.goto("/demo");
  await expect(page.locator(".fleet-row")).toHaveCount(4);
  await isAccessibleInBothThemes(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to operations" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Back to start" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeFocused();
  const heron = page.locator(".fleet-row", { hasText: "SIM-03 Heron" });
  await heron.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Digital twins" })).toBeVisible();
  await leavesNoTrace(page);
});
