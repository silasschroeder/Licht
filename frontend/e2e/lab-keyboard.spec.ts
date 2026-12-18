import { test, expect } from "@playwright/test";

// Keyboard-only walkthrough of /lab (no mouse): Tab into the map, arrows, Enter, Esc, n; and no keyboard trap.
// Uses ?synthetic=10000 so it does not depend on the cluster having broken workloads.
test.use({ viewport: { width: 1440, height: 900 } });

for (const proto of ["treemap", "racks", "flow"]) {
  test(`${proto}: keyboard-only walkthrough`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/lab/${proto}?synthetic=10000`);
    await page.waitForFunction(() => window.__lab?.marks! > 0, null, { timeout: 20_000 });

    // Tab from the top of the page must reach the canvas within a few stops
    const canvas = page.getByTestId("lab-canvas");
    let reached = false;
    for (let i = 0; i < 12 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await canvas.evaluate((el) => el === document.activeElement);
    }
    expect(reached, "canvas reachable by Tab").toBe(true);

    const focusId = () => page.evaluate(() => window.__lab!.focusId);
    await page.keyboard.press("ArrowRight");
    const a = await focusId();
    expect(a, "arrow focuses a mark").toBeTruthy();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowUp");
    expect(await focusId()).toBeTruthy();

    // Enter drills in, Esc drills out
    const level0 = await page.evaluate(() => window.__lab!.level);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    const level1 = await page.evaluate(() => window.__lab!.level);
    const inner = await focusId();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    const outer = await focusId();
    expect(level1).toBeGreaterThanOrEqual(level0);
    expect(outer, "Esc moves focus out to the parent").not.toBe(inner);

    // n visits broken items in order, wraps, and shows the blast radius; Esc clears it
    const broken = await page.evaluate(() => window.__lab!.broken);
    expect(broken.length).toBeGreaterThan(0);
    await page.keyboard.press("n");
    expect(await focusId()).toBe(broken[0]);
    await expect(page.getByTestId("blast")).toBeVisible();
    if (broken.length > 1) { await page.keyboard.press("n"); expect(await focusId()).toBe(broken[1]); }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("blast")).toBeHidden();
    await page.keyboard.press("Shift+n");
    expect(broken).toContain((await focusId())!);

    // no keyboard trap: Tab leaves the canvas
    await page.keyboard.press("Tab");
    expect(await canvas.evaluate((el) => el === document.activeElement)).toBe(false);
    expect(errors).toEqual([]);
  });
}
