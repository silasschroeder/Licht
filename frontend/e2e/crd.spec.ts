import { test, expect } from "@playwright/test";

// Needs the demo seed (scripts/kind-env.sh up|seed): CRD widgets.demo.licht.dev
// with two instances, and the Helm release demo-cache in namespace data.

test("api: CRD discovery lists the demo CRD with printer columns", async ({ request }) => {
  const res = await request.get("/api/crds");
  expect(res.ok()).toBeTruthy();
  const crds: { name: string; kind: string; scope: string; columns: { name: string }[] }[] =
    await res.json();
  const w = crds.find((c) => c.name === "widgets.demo.licht.dev");
  expect(w).toBeTruthy();
  expect(w!.kind).toBe("Widget");
  expect(w!.scope).toBe("Namespaced");
  expect(w!.columns.map((c) => c.name)).toEqual(["Size", "Replicas", "Phase"]);
});

test("api: custom resources list, namespace scope and yaml", async ({ request }) => {
  const all = await (await request.get("/api/custom/demo.licht.dev/v1/widgets")).json();
  expect(all.items.map((i: { name: string }) => i.name).sort()).toEqual(["gizmo", "sprocket"]);
  const shop = await (
    await request.get("/api/custom/demo.licht.dev/v1/widgets?namespace=shop")
  ).json();
  expect(shop.items).toHaveLength(1);
  expect(shop.items[0].cells.Replicas).toBe("3");
  const y = await request.get("/api/custom/demo.licht.dev/v1/widgets/sprocket/yaml?namespace=shop");
  expect(y.ok()).toBeTruthy();
  expect(await y.text()).toContain("kind: Widget");
  // Not a generic reader: built-in kinds are refused.
  const secrets = await request.get("/api/custom/core/v1/secrets");
  expect(secrets.ok()).toBeFalsy();
});

test("api: helm releases expose metadata only", async ({ request }) => {
  const res = await request.get("/api/helm/releases");
  expect(res.ok()).toBeTruthy();
  const text = await res.text();
  expect(text).not.toContain("manifest");
  expect(text).not.toContain("demo release for Licht");
  const rel = JSON.parse(text).find((r: { name: string }) => r.name === "demo-cache");
  expect(rel).toMatchObject({
    namespace: "data",
    chart: "demo-cache",
    version: "0.3.1",
    appVersion: "7.2.4",
    status: "deployed",
  });
  expect(rel.revision).toBeGreaterThanOrEqual(1);
});

test("ui: browse a custom resource from the rail and open its YAML", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("licht-theme", "dark"));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");

  const rail = page.getByRole("navigation", { name: "Navigation" });
  await rail.getByRole("button", { name: /Custom Resources/ }).waitFor();
  await rail.getByRole("button", { name: /demo\.licht\.dev/ }).click();
  await rail.getByRole("button", { name: /Widget$/ }).click();

  const table = page.getByTestId("custom-resource-table");
  await expect(table).toContainText("sprocket");
  await expect(table).toContainText("gizmo");
  await expect(table.getByRole("columnheader", { name: "Replicas" })).toBeVisible();

  await page.getByRole("button", { name: "View YAML for sprocket" }).click();
  await expect(page.getByText("kind: Widget")).toBeVisible();
  // Read-only: no edit or delete controls, no Overview tab.
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Overview" })).toHaveCount(0);

  // Evidence PNGs are tracked: only rewritten on request (EVIDENCE=1), so `make verify` leaves the tree clean.
  if (process.env.EVIDENCE === "1") await page.screenshot({ path: "../docs/evidence/parity-crd-ui-dark.png" });
  expect(errors).toEqual([]);
});

test("ui: Helm releases view", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("licht-theme", "dark"));
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "Navigation" });
  await rail.getByRole("button", { name: "Helm Releases" }).click();
  const table = page.getByTestId("helm-table");
  await expect(table).toContainText("demo-cache");
  await expect(table).toContainText("0.3.1");
  await expect(table).toContainText("7.2.4");
  await expect(table).toContainText("deployed");
  if (process.env.EVIDENCE === "1") await page.screenshot({ path: "../docs/evidence/parity-helm-ui-dark.png" });
});
