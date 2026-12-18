import { Page, expect } from "@playwright/test";

/** Open the dashboard, pick a namespace scope (optional) and a rail view. */
export async function openView(page: Page, view: string, namespace?: string) {
  await page.goto("/");
  await expect(page.getByText(view, { exact: true }).first()).toBeVisible();
  if (namespace) {
    await page.locator("select[aria-label='Namespace scope']").selectOption(namespace);
  }
  await page.getByText(view, { exact: true }).first().click();
}

/** Click "Interact" on a table row to open the resource drawer. */
export async function openDrawer(page: Page, rowName: RegExp | string) {
  await page.getByRole("button", { name: rowName }).first().click();
  await expect(page.getByRole("button", { name: "Close" }).first()).toBeVisible();
}
