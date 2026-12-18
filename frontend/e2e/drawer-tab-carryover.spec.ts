import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "./helpers";

// Regression (QA parity-2): the drawer stays mounted, so a Pod's Logs/Exec tab used to carry over to a
// custom resource and render for an unrelated pod with the same name. Needs the demo seed (CRD widgets, pod db-0 in data).
test("opening a custom resource after a pod's Logs tab lands on YAML with no Logs/Exec", async ({ page }) => {
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await openView(page, "Pods", "data");
  await openDrawer(page, /View YAML for db-0/);
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Close" }).first().click();

  await page.locator("select[aria-label='Namespace scope']").selectOption("");
  const rail = page.getByRole("navigation", { name: "Navigation" });
  await rail.getByRole("button", { name: /demo\.licht\.dev/ }).click();
  await rail.getByRole("button", { name: /Widget$/ }).click();
  await page.getByRole("button", { name: "View YAML for sprocket" }).click();
  await expect(page.getByText("kind: Widget")).toBeVisible();
  await expect(page.getByRole("button", { name: "Logs", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Exec", exact: true })).toHaveCount(0);
  expect(sockets.filter((u) => u.includes("/exec"))).toEqual([]);
});
