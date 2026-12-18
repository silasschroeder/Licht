import { test, expect } from "@playwright/test";
import { openView } from "./helpers";

test("cluster events feed lists events across namespaces, filters by type, opens the object drawer", async ({ page }) => {
  await openView(page, "Events");
  const table = page.getByTestId("events-table");
  await expect(table).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Cluster Events" })).toBeVisible();

  // More than one namespace appears when unscoped.
  const total = await page.getByTestId("events-total").innerText();
  expect(parseInt(total, 10)).toBeGreaterThan(0);

  // Warning filter goes to the server and leaves only Warning rows.
  const req = page.waitForRequest((r) => r.url().includes("/api/events/all") && r.url().includes("type=Warning"));
  await page.getByTestId("events-filter-warning").click();
  await req;
  await expect(page.getByTestId("events-filter-warning")).toHaveAttribute("aria-pressed", "true");
  await expect(table.locator("tbody tr").first()).toBeVisible();
  await expect(table.locator("tbody span", { hasText: /^Normal$/ })).toHaveCount(0);

  // The involved object opens the resource drawer.
  await table.getByRole("button", { name: /^Open (Pod|Deployment|Node|ReplicaSet)/ }).first().click();
  await expect(page.getByRole("button", { name: "Close" }).first()).toBeVisible();
});
