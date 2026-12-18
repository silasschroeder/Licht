import { test, expect } from "@playwright/test";
import { openView, openDrawer } from "./helpers";

test("api exposes RBAC kinds read-only", async ({ request }) => {
  for (const kind of ["serviceaccounts", "roles", "clusterroles", "rolebindings", "clusterrolebindings"]) {
    const res = await request.get(`/api/${kind}`);
    expect(res.ok(), kind).toBeTruthy();
    expect(Array.isArray(await res.json())).toBeTruthy();
  }
});

test("ClusterRoles stay visible under a namespace scope and have no write actions", async ({ page }) => {
  await openView(page, "ClusterRoles", "shop");
  await expect(page.getByRole("button", { name: /View YAML for cluster-admin/ })).toBeVisible();
  await openDrawer(page, /View YAML for cluster-admin/);
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Scale", exact: true })).toHaveCount(0);
});

test("ServiceAccounts list the namespace's accounts", async ({ page }) => {
  await openView(page, "ServiceAccounts", "shop");
  await expect(page.getByRole("button", { name: /View YAML for default/ })).toBeVisible();
});
