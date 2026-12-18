import { test, expect } from "@playwright/test";

test("api lists seeded demo pods", async ({ request }) => {
  const res = await request.get("/api/pods");
  expect(res.ok()).toBeTruthy();
  const pods: { namespace: string }[] = await res.json();
  expect(pods.some((p) => p.namespace === "shop")).toBeTruthy();
});

test("dashboard renders without console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.locator("body")).toContainText(/Home|Licht/i);
  await page.waitForTimeout(1500);
  expect(errors).toEqual([]);
});
