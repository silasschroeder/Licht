// QA (qa-parity-3) adversarial + evidence. Needs QA_RW (writable) and QA_RO (READ_ONLY=true) servers on kind-licht-dev.
import { test, expect, Page } from "@playwright/test";

const RW = process.env.QA_RW || "http://localhost:18081";
const RO = process.env.QA_RO || "http://localhost:18082";
const EV = "../docs/evidence";
const NODE = "kwok-node-050";

async function open(page: Page, base: string, t: "light" | "dark", view: string, ns?: string) {
  await page.addInitScript((v) => localStorage.setItem("licht-theme", v), t);
  await page.setViewportSize({ width: 1400, height: 850 });
  await page.goto(base + "/");
  await expect(page.getByText(view, { exact: true }).first()).toBeVisible();
  if (ns) await page.locator("select[aria-label='Namespace scope']").selectOption(ns);
  await page.getByText(view, { exact: true }).first().click();
}

test.afterEach(async ({ request }) => {
  await request.post(RW + "/api/nodes/cordon", { data: { name: NODE, cordon: false } });
});

for (const t of ["light", "dark"] as const) {
  test(`screenshots ${t}`, async ({ page }) => {
    await open(page, RW, t, "Nodes");
    await expect(page.getByTestId(`node-row-${NODE}`)).toBeVisible();
    await page.getByTestId(`node-row-${NODE}`).getByRole("button", { name: `Drain ${NODE}` }).click();
    await expect(page.getByTestId("drain-evict")).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `${EV}/qa-parity3-drain-dialog-${t}.png` });
    await page.getByRole("button", { name: "Cancel" }).click();

    await open(page, RW, t, "Events");
    await expect(page.getByTestId("events-table")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("events-filter-warning").click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EV}/qa-parity3-events-${t}.png` });

    await open(page, RW, t, "Pods", "shop");
    await page.getByTestId("label-selector-input").fill("app=web");
    await expect(page.getByTestId("label-selector-count")).toContainText(/3 of/);
    await page.screenshot({ path: `${EV}/qa-parity3-labelselector-${t}.png` });

    await open(page, RW, t, "StorageClasses");
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EV}/qa-parity3-storageclasses-${t}.png` });

    await open(page, RW, t, "Pods", "shop");
    await page.getByRole("button", { name: /View YAML for web-/ }).first().click();
    await page.getByRole("button", { name: "Logs", exact: true }).click();
    await expect(page.locator("text=kube-probe").first()).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("log-filter-input").fill("kube-probe");
    await expect(page.getByTestId("log-hit").first()).toBeVisible();
    await page.screenshot({ path: `${EV}/qa-parity3-logfilter-${t}.png` });
  });
}

test("read-only UI hides node cordon/drain buttons and API 403s", async ({ page, request }) => {
  await open(page, RO, "light", "Nodes");
  await expect(page.getByTestId("read-only-badge")).toBeVisible();
  await expect(page.getByTestId(`node-row-${NODE}`)).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Cordon|Drain|Uncordon) / })).toHaveCount(0);
  const r = await request.post(RO + "/api/nodes/cordon", { data: { name: NODE, cordon: true } });
  expect(r.status()).toBe(403);
});

test("label selector on deployments + labelSelector on every list handler rejects garbage", async ({ request }) => {
  const ok = await request.get(RW + "/api/deployments?labelSelector=app%3Dweb");
  expect(ok.status()).toBe(200);
  expect((await ok.json()).length).toBeGreaterThan(0);
  for (const p of ["pods", "nodes", "deployments", "secrets", "storageclasses"]) {
    const bad = await request.get(`${RW}/api/${p}?labelSelector=${encodeURIComponent("a=b=c")}`);
    expect(bad.status(), p).toBe(400);
  }
  const long = await request.get(`${RW}/api/pods?labelSelector=${"a".repeat(2000)}`);
  expect(long.status()).toBe(400);
});

test("log lines with HTML are rendered as text, not markup", async ({ page }) => {
  await open(page, RW, "light", "Pods", "shop");
  await page.getByRole("button", { name: /View YAML for web-/ }).first().click();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.locator("text=kube-probe").first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("log-filter-regex").click();
  await page.getByTestId("log-filter-input").fill("<img src=x onerror=window.__x=1>|.");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__x)).toBeUndefined();
});
