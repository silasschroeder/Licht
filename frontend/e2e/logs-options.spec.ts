import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "./helpers";

test("pod logs toolbar sends previous/timestamps/since/tail and offers download", async ({ page }) => {
  await openView(page, "Pods", "shop");
  await openDrawer(page, /View YAML for web-/);
  await page.getByRole("button", { name: "Logs", exact: true }).click();

  const toolbar = page.locator("select[aria-label='Since']");
  await expect(toolbar).toBeVisible();
  await expect(page.locator("select[aria-label='Tail lines']")).toBeVisible();
  await expect(page.getByTestId("log-download")).toBeVisible();

  const ts = page.waitForRequest((r) => /\/api\/pods\/logs\?/.test(r.url()) && r.url().includes("timestamps=true"));
  await page.getByRole("button", { name: "timestamps" }).click();
  await ts;

  const since = page.waitForRequest((r) => /\/api\/pods\/logs\?/.test(r.url()) && r.url().includes("since=15m"));
  await toolbar.selectOption("15m");
  const sinceReq = await since;
  expect(sinceReq.url()).toContain("timestamps=true");

  const tail = page.waitForRequest((r) => /\/api\/pods\/logs\?/.test(r.url()) && r.url().includes("tail=100"));
  await page.locator("select[aria-label='Tail lines']").selectOption("100");
  await tail;

  const prev = page.waitForRequest((r) => /\/api\/pods\/logs\?/.test(r.url()) && r.url().includes("previous=true"));
  await page.getByRole("button", { name: "previous" }).click();
  await prev;
});

test("log download produces a .log file", async ({ page }) => {
  await openView(page, "Pods", "shop");
  await openDrawer(page, /View YAML for web-/);
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const dl = page.getByTestId("log-download");
  await expect(dl).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), dl.click()]);
  expect(file.suggestedFilename()).toMatch(/^web-.*\.log$/);
});
