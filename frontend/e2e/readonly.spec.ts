import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "./helpers";

// A second server (READ_ONLY=true) is started by playwright.config.ts.
const RO = `http://localhost:${Number(process.env.E2E_PORT || "18080") + 1}`;

test.describe("read-only server", () => {
  test.use({ baseURL: RO });

  test("capabilities reports readOnly and writes are 403", async ({ request }) => {
    const caps = await (await request.get("/api/capabilities")).json();
    expect(caps.readOnly).toBe(true);
    const writes = [
      request.post("/api/scale", { data: { kind: "Deployment", namespace: "shop", name: "web", replicas: 1 } }),
      request.post("/api/restart", { data: { kind: "Deployment", namespace: "shop", name: "web" } }),
      request.post("/api/rollback", { data: { namespace: "shop", name: "api", revision: 1 } }),
      request.delete("/api/resource?kind=Pod&namespace=shop&name=nope"),
      request.put("/api/yaml?kind=Pod&namespace=shop&name=nope", { data: "x" }),
      request.post("/api/resource", { data: "x" }),
      request.post("/api/nodes/cordon", { data: { name: "kwok-node-100", cordon: true } }),
      request.post("/api/nodes/drain", { data: { name: "kwok-node-100", dryRun: true } }),
    ];
    for (const res of await Promise.all(writes)) expect(res.status()).toBe(403);
    // Reads still work.
    expect((await request.get("/api/pods")).ok()).toBeTruthy();
  });

  test("UI hides write controls and shows the read-only badge", async ({ page }) => {
    await openView(page, "Deployments", "shop");
    await expect(page.getByTestId("read-only-badge")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create resource" })).toHaveCount(0);
    await openDrawer(page, /View YAML for api/);
    await expect(page.getByRole("button", { name: "Explain" })).toBeVisible();
    for (const name of ["Scale", "Restart", "Delete"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }
    await expect(page.getByRole("button", { name: "Rollback" })).toHaveCount(0);
  });

  test("Nodes view has no cordon or drain controls", async ({ page }) => {
    await openView(page, "Nodes");
    await expect(page.getByTestId("node-row-kwok-node-100")).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Cordon|Uncordon|Drain) / })).toHaveCount(0);
  });

  test("pod drawer has no Exec tab", async ({ page }) => {
    await openView(page, "Pods", "shop");
    await openDrawer(page, /View YAML for web-/);
    await expect(page.getByRole("button", { name: "Logs", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Exec", exact: true })).toHaveCount(0);
  });
});

test.describe("writable server", () => {
  test("capabilities reports readOnly=false and UI offers write controls", async ({ page, request }) => {
    expect((await (await request.get("/api/capabilities")).json()).readOnly).toBe(false);
    await openView(page, "Deployments", "shop");
    await expect(page.getByRole("button", { name: "Create resource" })).toBeVisible();
    await openDrawer(page, /View YAML for api/);
    for (const name of ["Scale", "Restart", "Delete"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    }
  });
});
