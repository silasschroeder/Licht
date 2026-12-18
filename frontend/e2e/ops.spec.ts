import { test, expect, Page } from "@playwright/test";
import path from "node:path";

// Opens the AI Ops panel against the kind cluster. Diagnosing only runs a
// server-side dry-run, so this never writes to the cluster. Nothing is approved.

async function openOps(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "AI Ops" }).first().click();
  await expect(page.getByTestId("ops-panel")).toBeVisible();
}

test("ops panel opens and shows problems, audit log and permissions", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openOps(page);
  await expect(page.getByText(/shown as a diff before anything is written/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Audit log" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Agent permissions" })).toBeVisible();
  // Auto-apply defaults to off everywhere.
  const pressed = page.locator('[aria-label="Agent permissions"] button[aria-pressed="true"]');
  await expect(pressed).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("api settings default to an empty auto-apply allowlist", async ({ request }) => {
  const res = await request.get("/api/ops/settings");
  expect(res.ok()).toBeTruthy();
  const s = await res.json();
  expect(s.autoApplyNamespaces).toEqual([]);
});

test("writes without a JSON content type are refused", async ({ request }) => {
  const res = await request.post("/api/ops/apply", {
    headers: { "Content-Type": "text/plain" },
    data: '{"proposalId":"x"}',
  });
  expect(res.status()).toBe(415);
});

test("other write routes refuse a no-preflight content type too", async ({ request }) => {
  for (const path of ["/api/scale", "/api/restart", "/api/rollback", "/api/resource"]) {
    const res = await request.post(path, {
      headers: { "Content-Type": "text/plain" },
      data: '{"kind":"Deployment","namespace":"shop","name":"web","replicas":1}',
    });
    expect(res.status(), path).toBe(415);
  }
});

test("diagnosing a problem shows a proposal without writing", async ({ page }) => {
  await openOps(page);
  const items = page.locator('[aria-label="Detected problems"] li button');
  await expect(items.first()).toBeVisible({ timeout: 20_000 });
  // Prefer an image-pull problem: it has a concrete fix, so the diff is shown.
  const imagePull = items.filter({ hasText: "Image pull failed" });
  const first = (await imagePull.count()) > 0 ? imagePull.first() : items.first();
  await expect(first).toBeVisible({ timeout: 20_000 });
  await first.click();
  await expect(page.getByTestId("ops-proposal")).toBeVisible({ timeout: 15_000 });

  if (process.env.OPS_SCREENSHOTS) {
    const dir = path.resolve(__dirname, "../../docs/ui");
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.setViewportSize({ width: 1440, height: 1100 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(dir, `ops-${theme}.png`), fullPage: true });
    }
  }
});
