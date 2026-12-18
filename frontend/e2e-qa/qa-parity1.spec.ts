// QA (qa-perf) adversarial checks for agent/parity-1. Needs live servers + fixtures:
//   ns qa-tmp: deployment web (2 revisions), pod spam (12000 log lines), on kind-licht-dev.
import { test, expect, Page } from "@playwright/test";
import * as fs from "fs";

const RW = process.env.QA_RW || "http://localhost:8086";
const RO = process.env.QA_RO || "http://localhost:8088";
const EV = "../docs/evidence";

async function theme(page: Page, t: "light" | "dark") {
  await page.addInitScript((v) => localStorage.setItem("licht-theme", v), t);
}
async function openView(page: Page, base: string, view: string, ns: string) {
  await page.goto(base + "/");
  await expect(page.getByText(view, { exact: true }).first()).toBeVisible();
  await page.locator("select[aria-label='Namespace scope']").selectOption(ns);
  await page.getByText(view, { exact: true }).first().click();
}

for (const t of ["light", "dark"] as const) {
  test(`screenshots ${t}`, async ({ page }) => {
    await theme(page, t);
    await page.setViewportSize({ width: 1400, height: 850 });
    await openView(page, RW, "Roles", "kube-system");
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EV}/qa-parity1-rbac-roles-${t}.png` });
    await openView(page, RW, "ClusterRoleBindings", "kube-system");
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EV}/qa-parity1-rbac-crb-${t}.png` });

    await openView(page, RW, "Deployments", "qa-tmp");
    await page.getByRole("button", { name: /View YAML for web/ }).first().click();
    await expect(page.getByText("Rollout history")).toBeVisible();
    await expect(page.getByText(/#\d/).first()).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EV}/qa-parity1-rollout-${t}.png` });

    await openView(page, RO, "Deployments", "qa-tmp");
    await expect(page.getByTestId("read-only-badge")).toBeVisible();
    await page.screenshot({ path: `${EV}/qa-parity1-readonly-${t}.png` });
    await page.getByRole("button", { name: /View YAML for web/ }).first().click();
    await expect(page.getByText("Rollout history")).toBeVisible();
    await expect(page.getByRole("button", { name: "Rollback" })).toHaveCount(0);
    await page.screenshot({ path: `${EV}/qa-parity1-readonly-drawer-${t}.png` });
  });
}

test("UI rollback through drawer; history refreshes", async ({ page, request }) => {
  await theme(page, "dark");
  const img = async () => {
    const y = await (await request.get(`${RW}/api/yaml?kind=deployment&namespace=qa-tmp&name=web`)).text();
    return /image: (\S+)/.exec(y)![1];
  };
  const before = await img();
  page.on("dialog", (d) => d.accept());
  await openView(page, RW, "Deployments", "qa-tmp");
  await page.getByRole("button", { name: /View YAML for web/ }).first().click();
  await expect(page.getByText("Rollout history")).toBeVisible();
  await page.getByRole("button", { name: "Rollback" }).first().click();
  await expect.poll(img, { timeout: 10_000 }).not.toBe(before);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${EV}/qa-parity1-rollout-after-ui-rollback-dark.png` });
  // does the "current" marker move without reopening the drawer?
  const rows = await page.locator("li").filter({ hasText: /^#\d/ }).allTextContents();
  console.log("HISTORY ROWS AFTER ROLLBACK:", JSON.stringify(rows));
});

test("log download after 'all lines' on 12000-line pod is complete?", async ({ page }) => {
  await openView(page, RW, "Pods", "qa-tmp");
  await page.getByRole("button", { name: /View YAML for spam/ }).first().click();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.locator("select[aria-label='Tail lines']").selectOption("all");
  await page.waitForTimeout(5000);
  const dl = page.getByRole("button", { name: "download" });
  const [file] = await Promise.all([page.waitForEvent("download"), dl.click()]);
  const p = await file.path();
  const n = fs.readFileSync(p!, "utf8").split("\n").filter(Boolean).length;
  console.log("DOWNLOAD", file.suggestedFilename(), "lines=", n, "of 12000");
  expect(n).toBe(12000);
});
