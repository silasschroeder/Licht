import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

// The cluster map (treemap on live ResourceData) is the only Home overview.
// LAB_RECORD=1 also writes docs/ui/integrated-treemap-{light,dark}.png.
const SHOTS = path.resolve(__dirname, "../../docs/ui");
const RECORD = process.env.LAB_RECORD === "1";

test.use({ viewport: { width: 1440, height: 900 } });

async function openMap(page: Page, theme: "light" | "dark" = "dark") {
    await page.addInitScript((t) => localStorage.setItem("licht-theme", t), theme);
  await page.goto("/");
  await expect(page.getByTestId("cluster-map")).toBeVisible();
  // marks appear once the live graph has been built from REST + the watch stream
  await page.waitForFunction(() => (window.__lab?.marks || 0) > 0, null, { timeout: 20_000 });
}

test("cluster map loads, n focuses a broken item, Enter opens the drawer", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openMap(page);
  await page.waitForTimeout(1500); // let the SSE SYNC land so owners and broken status are live
  const canvas = page.getByTestId("lab-canvas");
  await canvas.focus();

  const broken = await page.evaluate(() => window.__lab!.broken);
  if (broken.length) {
    await page.keyboard.press("n");
    const focus = await page.evaluate(() => window.__lab!.focusId);
    expect(broken).toContain(focus);
    await expect(page.getByTestId("impact-path")).toBeVisible();
  } else {
    await page.keyboard.press("ArrowRight");
  }

  // Enter zooms through containers (namespace -> workload -> pod); on a leaf it opens the resource drawer
  const close = page.getByRole("button", { name: "Close" }).first();
  for (let i = 0; i < 4 && !(await close.isVisible()); i++) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
  }
  await expect(close).toBeVisible();
  expect(errors).toEqual([]);
});

test("no classic switch; stale licht-overview key is ignored and cleared", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("licht-overview", "classic"));
  await openMap(page);
  await expect(page.getByTestId("cluster-map")).toBeVisible();
  await expect(page.getByTestId("overview-switch")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Classic" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("licht-overview"))).toBeNull();
});

test("group by nodes and / search", async ({ page }) => {
  await openMap(page);
  await page.getByTestId("map-group").getByRole("radio", { name: "Nodes" }).click();
  await page.waitForFunction(() => (window.__lab?.marks || 0) > 0);
  await page.getByTestId("lab-canvas").focus();
  await page.keyboard.press("/");
  await expect(page.getByTestId("map-search")).toBeFocused();
  await page.keyboard.type("kube");
  await expect(page.getByText(/\d+ match/)).toBeVisible();
  await page.getByTestId("map-group").getByRole("radio", { name: "Workloads" }).click();
});

test("group by apps: radiogroup keys, cross-namespace app, pods nested in workloads", async ({ page }) => {
  await openMap(page);
  const group = page.getByTestId("map-group");
  await group.getByRole("radio", { name: "Workloads" }).focus();
  await page.keyboard.press("ArrowRight"); // Workloads -> Nodes
  await page.keyboard.press("ArrowRight"); // Nodes -> Apps
  await expect(group.getByRole("radio", { name: "Apps" })).toHaveAttribute("aria-checked", "true");
  await page.waitForFunction(() => (window.__lab?.marks || 0) > 0);
  await expect(page.getByLabel("Apps cluster map", { exact: false })).toBeVisible();
  // the demo seeds app.kubernetes.io/part-of=storefront on workloads in shop and data
  await page.getByTestId("lab-canvas").focus();
  await page.keyboard.press("/");
  await page.keyboard.type("storefront");
  await expect(page.getByText(/\d+ match/)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
  const facts = page.getByRole("complementary", { name: "Details" });
  await expect(facts).toContainText("Application");
  await expect(facts).toContainText("data, shop");
  await expect(page.getByTestId("map-open")).toHaveCount(0); // an app has no object to open
  await group.getByRole("radio", { name: "Workloads" }).click();
});

test("screenshots apps light + dark", async ({ context }) => {
  test.skip(!RECORD, "set LAB_RECORD=1 to write docs/ui/integrated-apps-*.png");
  for (const theme of ["light", "dark"] as const) {
    const page = await context.newPage(); // a fresh page: init scripts of an earlier theme would otherwise still run
    await openMap(page, theme);
    await page.getByTestId("map-group").getByRole("radio", { name: "Apps" }).click();
    await page.waitForFunction(() => (window.__lab?.marks || 0) > 0);
    await page.waitForTimeout(2500);
    // light: the app overview; dark: after `n` (worst item focused, impact path in the panel)
    if (theme === "dark") {
      await page.getByTestId("lab-canvas").focus();
      await page.keyboard.press("n");
      await page.waitForTimeout(600);
    }
    await page.screenshot({ path: path.join(SHOTS, `integrated-apps-${theme}.png`) });
    await page.close();
  }
});

test("screenshots apps storefront light + dark", async ({ context }) => {
  test.skip(!RECORD, "set LAB_RECORD=1 to write docs/ui/qa-apps-storefront-*.png");
  for (const theme of ["light", "dark"] as const) {
    const page = await context.newPage();
    await openMap(page, theme);
    await page.getByTestId("map-group").getByRole("radio", { name: "Apps" }).click();
    await page.waitForFunction(() => (window.__lab?.marks || 0) > 0);
    await page.waitForTimeout(1500);
    // keyboard only: search the cross-namespace app, Enter focuses it (shop + data workloads side by side)
    await page.getByTestId("lab-canvas").focus();
    await page.keyboard.press("/");
    await page.keyboard.type("storefront");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOTS, `qa-apps-storefront-${theme}.png`) });
    await page.close();
  }
});

test("screenshots light + dark", async ({ page }) => {
  test.skip(!RECORD, "set LAB_RECORD=1 to write docs/ui/integrated-treemap-*.png");
  for (const theme of ["light", "dark"] as const) {
    await openMap(page, theme);
    await page.waitForTimeout(2500);
    // light: the landing overview as-is; dark: after `n` (worst item focused, impact path in the panel)
    if (theme === "dark") {
      await page.getByTestId("lab-canvas").focus();
      await page.keyboard.press("n");
      await page.waitForTimeout(600);
    }
    await page.screenshot({ path: path.join(SHOTS, `integrated-treemap-${theme}.png`) });
  }
});
