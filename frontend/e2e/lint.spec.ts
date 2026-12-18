import { test, expect } from "@playwright/test";
import { openView } from "./helpers";
import path from "node:path";

// LINT_RECORD=1 also writes docs/ui/lint-light.png and lint-dark.png.
test("lint view lists findings from the live cluster, filters by severity, opens the drawer", async ({ page }) => {
  await openView(page, "Lint");
  await expect(page.getByRole("heading", { name: "Cluster Lint" })).toBeVisible();
  const view = page.getByTestId("lint-view");
  await expect(view).toBeVisible();

  // findings arrive with the watch SYNC; the demo workloads set no limits/probes, so something is flagged
  await expect(page.getByTestId("lint-flagged")).not.toHaveText("0", { timeout: 20_000 });
  const score = parseInt(await page.getByTestId("lint-score").innerText(), 10);
  expect(score).toBeLessThan(100);

  // keyboard: a check header is focusable and expands with Enter
  const check = page.getByTestId("lint-check-noLimits");
  expect(parseInt((await check.getAttribute("data-count")) || "0", 10)).toBeGreaterThan(0);
  const head = check.getByRole("button").first();
  await head.focus();
  await page.keyboard.press("Enter");
  await expect(head).toHaveAttribute("aria-expanded", "true");

  // severity filter hides warnings
  await page.getByTestId("lint-filter-info").click();
  await expect(page.getByTestId("lint-filter-info")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("lint-check-privileged")).toHaveCount(0);
  await expect(page.getByTestId("lint-check-noLimits")).toBeVisible();

  if (process.env.LINT_RECORD) {
    await page.getByTestId("lint-filter-all").click();
    const dir = path.resolve(__dirname, "../../docs/ui");
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(dir, `lint-${theme}.png`), fullPage: false });
    }
  }

  // a finding opens the shared resource drawer
  await page.getByTestId("lint-filter-all").click();
  await check.getByRole("button", { name: /^Open / }).first().click();
  await expect(page.getByRole("button", { name: "Close" }).first()).toBeVisible();
});
