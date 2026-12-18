import { test, expect } from "@playwright/test";
import { openView } from "./helpers";

test("StorageClasses are listed read-only next to PVs", async ({ page }) => {
  await openView(page, "StorageClasses");
  const table = page.getByRole("table", { name: "storageClasses table" });
  await expect(table).toBeVisible();
  await expect(table.getByRole("row", { name: /standard.*rancher\.io\/local-path/ })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Default" })).toBeVisible();
  await table.getByRole("button", { name: /View YAML for standard/ }).click();
  await expect(page.getByRole("button", { name: "Close" }).first()).toBeVisible();
  for (const name of ["Delete", "Edit", "Scale", "Restart"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
});
