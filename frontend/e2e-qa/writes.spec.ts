import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "../e2e/helpers";

const YAML = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: qa-hard
  namespace: shop
spec:
  replicas: 1
  selector:
    matchLabels: {app: qa-hard}
  template:
    metadata:
      labels: {app: qa-hard}
    spec:
      containers:
      - name: c
        image: busybox:1.36
        command: ["sleep","3600"]
`;

test("write paths through the UI", async ({ page, request }) => {
  const log: string[] = [];
  page.on("response", (r) => { const m = r.request().method(); if (m !== "GET" && r.url().includes("/api/")) log.push(`${m} ${new URL(r.url()).pathname} ${r.status()} [${r.request().headers()["content-type"] ?? "-"}]`); });
  page.on("dialog", (d) => d.accept(d.type() === "prompt" ? "2" : undefined));
  await page.goto("/");
  await page.locator("button[aria-label='Create resource']").click();
  await page.getByRole("dialog", { name: "Create resource" }).getByRole("button", { name: "YAML", exact: true }).click();
  await page.getByRole("dialog", { name: "Create resource" }).locator("textarea").fill(YAML);
  await page.getByRole("dialog", { name: "Create resource" }).getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Create resource" })).toHaveCount(0, { timeout: 10_000 });

  await openView(page, "Deployments", "shop");
  await openDrawer(page, /View YAML for qa-hard/);
  await page.getByRole("button", { name: "Scale", exact: true }).click();
  await expect.poll(() => log.some((l) => l.startsWith("POST /api/scale"))).toBeTruthy();
  // drawer closes on success; reopen and restart
  await openDrawer(page, /View YAML for qa-hard/);
  await page.getByRole("button", { name: "Restart", exact: true }).click();
  await expect.poll(() => log.some((l) => l.startsWith("POST /api/restart"))).toBeTruthy();
  await page.waitForTimeout(1500);
  await openDrawer(page, /View YAML for qa-hard/);
  await page.getByRole("button", { name: "Rollback", exact: true }).first().click();
  await expect.poll(() => log.some((l) => l.startsWith("POST /api/rollback"))).toBeTruthy();
  await page.waitForTimeout(1000);
  await openDrawer(page, /View YAML for qa-hard/);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => log.some((l) => l.startsWith("DELETE /api/resource"))).toBeTruthy();
  await page.waitForTimeout(500);
  console.log("WRITELOG\n" + log.join("\n"));
  for (const l of log) expect(l, l).not.toContain(" 415 ");
  expect(log.filter((l) => /\s20\d\s/.test(l)).length).toBe(log.length);
});

test("exec terminal opens same-origin", async ({ page }) => {
  const ws: string[] = [];
  page.on("websocket", (w) => { ws.push("open " + w.url()); w.on("framereceived", () => ws.push("frame")); w.on("close", () => ws.push("close")); });
  await openView(page, "Pods", "shop");
  await openDrawer(page, /View YAML for web-/);
  await page.getByRole("button", { name: "Exec", exact: true }).click();
  await page.waitForTimeout(4000);
  console.log("WS " + ws.slice(0, 5).join(" | "));
  expect(ws.some((x) => x.startsWith("open"))).toBeTruthy();
  expect(ws.filter((x) => x === "frame").length).toBeGreaterThan(0);
  await page.screenshot({ path: "test-results/exec.png" });
});
