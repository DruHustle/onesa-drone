import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("anonymous visitors can explore synthetic examples without an API", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/**", route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await page.goto("/explore");
  await expect(page.getByRole("heading", { level: 1, name: "Where deliveries learn to fly." })).toBeVisible();
  await page.getByText("Synthetic example", { exact: true }).first().click();
  await expect(page.getByText(/Demo aircraft D-14/)).toBeVisible();
  // The examples describe what the console does: a low battery stops planning; nothing waits for an inspection.
  await expect(page.getByText(/no delivery can be planned with it until then/)).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/battery inspection|flagged for review|last known reading/);
  await expect(page.getByRole("link", { name: "Create an Onesa account" })).toHaveAttribute(
    "href", "https://account.onesa.eu/register?product=drone&platform=web&audience=user",
  );
  expect(requests).toEqual([]);
  await page.unroute("**/api/**");
  // Feature cards open the matching demo screen; signing in stays one click away.
  await expect(page.getByRole("link", { name: "Open Fleet in the demo" })).toHaveAttribute("href", "/demo?view=fleet");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/console$/);
  await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible();
});

test("the public overview leads with the demo, keeps sign-in in view and stays accessible on a phone", async ({ page }) => {
  await page.route("**/api/**", route => route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/explore");
  const nav = page.getByRole("navigation", { name: "Onesa Drone account" });
  await expect(nav.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/console");
  const signIn = await nav.getByRole("link", { name: "Sign in" }).boundingBox();
  expect(signIn!.y + signIn!.height).toBeLessThan(844);
  expect(signIn!.height).toBeGreaterThanOrEqual(44);
  const start = page.getByRole("navigation", { name: "Get started" });
  await expect(start.getByRole("link").first()).toHaveText("Explore the demo");
  const demo = await start.getByRole("link", { name: "Explore the demo" }).boundingBox();
  expect(demo!.y + demo!.height).toBeLessThan(844);
  await expect(page.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "https://onesa.eu/en/privacy");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Visual first: every product screen is described, sized and actually loads.
  const shots = page.locator("main img");
  await expect(shots).toHaveCount(6);
  for (const shot of await shots.all()) {
    await shot.scrollIntoViewIfNeeded();
    await expect(shot).toHaveAttribute("alt", /simulat|synthetic|illustrative/i);
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations,
    ).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`overview-${colorScheme}-390.png`), fullPage: true });
  }
});

for (const [width, height] of [[375, 812], [320, 812]] as const) {
  test(`the whole sign-in form fits the first view at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/console");
    await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const button = await page.getByRole("button", { name: /^Sign in/ }).boundingBox();
      expect(button!.y + button!.height).toBeLessThanOrEqual(height);
      // Nothing is hidden to make it fit: the honesty line stays on screen.
      await expect(page.getByText("Under development. Simulation only.")).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}
