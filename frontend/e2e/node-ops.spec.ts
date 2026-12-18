import { test, expect } from "@playwright/test";
import { openView } from "./helpers";

// Uses a kwok fake node (never the real control-plane node). Its pods belong to
// a Deployment, so evicted pods are recreated elsewhere. Always uncordons.
// The node is picked per run (kwok node with the most pods) because a previous
// drain run leaves its node empty, which would hide the eviction plan.
let NODE = "kwok-node-100";

test.beforeAll(async ({ request }) => {
  const pods: { node?: string }[] = await (await request.get("/api/pods")).json();
  const counts = new Map<string, number>();
  for (const p of pods) if (p.node?.startsWith("kwok-node-")) counts.set(p.node, (counts.get(p.node) || 0) + 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) NODE = best[0];
});

test.afterEach(async ({ request }) => {
  await request.post("/api/nodes/cordon", { data: { name: NODE, cordon: false } });
});

test("cordon and uncordon a node through the confirm dialog", async ({ page }) => {
  await openView(page, "Nodes");
  const row = page.getByTestId(`node-row-${NODE}`);
  await expect(row).toBeVisible();
  await expect(page.getByTestId(`node-cordoned-${NODE}`)).toHaveCount(0);

  await row.getByRole("button", { name: `Cordon ${NODE}` }).click();
  await expect(page.getByTestId("node-dialog")).toContainText(`Cordon ${NODE}`);
  await page.getByTestId("node-dialog-confirm").click();
  await expect(page.getByTestId("node-action-done")).toContainText("Cordoned");
  await page.getByRole("button", { name: "Close" }).click();

  // The watch stream flips the badge without a reload.
  await expect(page.getByTestId(`node-cordoned-${NODE}`)).toBeVisible();

  await row.getByRole("button", { name: `Uncordon ${NODE}` }).click();
  await page.getByTestId("node-dialog-confirm").click();
  await expect(page.getByTestId("node-action-done")).toContainText("Uncordoned");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId(`node-cordoned-${NODE}`)).toHaveCount(0);
});

test("drain shows a dry-run plan before anything changes, cancel leaves the node alone", async ({ page, request }) => {
  await openView(page, "Nodes");
  await page.getByTestId(`node-row-${NODE}`).getByRole("button", { name: `Drain ${NODE}` }).click();
  await expect(page.getByTestId("drain-evict")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("node-dialog-confirm")).toContainText(/Cordon and evict \d+ pods?/);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("node-dialog")).toHaveCount(0);
  const nodes = await (await request.get("/api/nodes")).json();
  expect(nodes.find((n: any) => n.name === NODE).unschedulable).toBe(false);
});

test("drain cordons the node and evicts its pods; control-plane has no drain button", async ({ page, request }) => {
  test.setTimeout(120_000); // ~100 real evictions
  await openView(page, "Nodes");
  await expect(page.getByRole("button", { name: /^Drain .*control-plane/ })).toHaveCount(0);

  await page.getByTestId(`node-row-${NODE}`).getByRole("button", { name: `Drain ${NODE}` }).click();
  await expect(page.getByTestId("drain-evict")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("node-dialog-confirm").click();
  await expect(page.getByTestId("drain-result")).toContainText(/Node cordoned\. \d+ evicted/, { timeout: 90_000 });
  const nodes = await (await request.get("/api/nodes")).json();
  expect(nodes.find((n: any) => n.name === NODE).unschedulable).toBe(true);
});
