import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "./helpers";

test("log filter narrows lines, highlights matches, shows a count, supports regex and case", async ({ page }) => {
  await openView(page, "Pods", "shop");
  await openDrawer(page, /View YAML for web-/);
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.locator("text=kube-probe").first()).toBeVisible({ timeout: 20_000 });

  const input = page.getByTestId("log-filter-input");
  await input.fill("kube-probe");
  await expect(page.getByTestId("log-hit").first()).toHaveText("kube-probe");
  await expect(page.getByTestId("log-filter-count")).toContainText(/\d+ \/ \d+ lines/);

  // A pattern that matches nothing empties the view.
  await input.fill("zzz-no-such-line");
  await expect(page.getByText("No lines match the filter.")).toBeVisible();

  // Plain mode escapes regex metacharacters; regex mode interprets them.
  await input.fill("GET \\/ HTTP\\/1\\.1\" 200");
  await expect(page.getByText("No lines match the filter.")).toBeVisible();
  await page.getByTestId("log-filter-regex").click();
  await expect(page.getByTestId("log-hit").first()).toBeVisible();

  // Invalid regex is flagged without hiding the log.
  await input.fill("(");
  await expect(page.getByTestId("log-filter-error")).toBeVisible();

  // Case sensitivity.
  await page.getByTestId("log-filter-regex").click();
  await input.fill("KUBE-PROBE");
  await expect(page.getByTestId("log-hit").first()).toBeVisible();
  await page.getByTestId("log-filter-case").click();
  await expect(page.getByText("No lines match the filter.")).toBeVisible();
});
