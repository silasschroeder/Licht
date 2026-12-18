import { test, expect } from "@playwright/test";
import { openView } from "./helpers";

test("label selector filters the pod table server-side and validates input", async ({ page }) => {
  await openView(page, "Pods", "shop");
  const input = page.getByTestId("label-selector-input");
  await expect(page.getByRole("row", { name: /web-/ }).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /api-/ }).first()).toBeVisible();

  const req = page.waitForRequest((r) => r.url().includes("/api/pods?") && r.url().includes("labelSelector=app%3Dweb"));
  await input.fill("app=web");
  await req;
  await expect(page.getByTestId("label-selector-count")).toContainText(/3 of \d+/);
  await expect(page.getByRole("row", { name: /web-/ }).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /api-/ })).toHaveCount(0);

  await input.fill("app in (web,api),app!=web");
  await expect(page.getByRole("row", { name: /web-/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /api-/ }).first()).toBeVisible();

  // Malformed selectors are flagged client-side and do not filter.
  await input.fill("env in (a,b");
  await expect(page.getByTestId("label-selector-error")).toBeVisible();

  await page.getByRole("button", { name: "Clear label selector" }).click();
  await expect(page.getByRole("row", { name: /web-/ }).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /api-/ }).first()).toBeVisible();
});
