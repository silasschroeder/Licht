import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// Loads each /lab prototype on the live licht-dev cluster (~10k kwok pods + lab-broken faults),
// writes light/dark/zoomed screenshots to docs/ui/ and frame metrics to perf/frontend-metrics.json.
const ROOT = path.resolve(__dirname, "../..");
const SHOTS = path.join(ROOT, "docs/ui");
const METRICS = path.join(ROOT, "perf/frontend-metrics.json");
const PROTOS = ["treemap", "racks", "flow"] as const;
const metrics: Record<string, number> = {};

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1440, height: 900 } });

async function open(page: Page, proto: string, theme: "light" | "dark") {
  await page.addInitScript((t) => localStorage.setItem("licht-theme", t), theme);
  await page.goto(`/lab/${proto}`);
  await page.waitForFunction(() => window.__lab?.firstRenderMs !== undefined && window.__lab.marks > 0, null, { timeout: 20_000 });
  await page.waitForTimeout(250);
}

for (const proto of PROTOS) {
  test(`${proto}: renders live data, flags broken, reachable with n`, async ({ page }) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await open(page, proto, "light");
    await page.screenshot({ path: path.join(SHOTS, `${proto}-light.png`) });

    await open(page, proto, "dark");
    metrics[`lab_${proto}_first_render_ms`] = Math.round(await page.evaluate(() => window.__lab!.firstRenderMs!));
    await page.screenshot({ path: path.join(SHOTS, `${proto}-dark.png`) });

    // find broken: summary flags it, `n` focuses a broken item and opens its blast radius
    await expect(page.getByTestId("broken-summary")).toContainText(/\d+ broken/);
    await page.getByTestId("lab-canvas").focus();
    await page.keyboard.press("n");
    const { focusId, broken, focusAt } = await page.evaluate(() => ({ ...window.__lab! }));
    expect(broken.length).toBeGreaterThan(0);
    expect(broken).toContain(focusId);
    expect(focusId).toContain("lab-broken");
    await expect(page.getByTestId("blast")).toBeVisible();
    metrics[`lab_${proto}_find_broken_ms`] = Math.round(focusAt!);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, `${proto}-zoomed.png`) });
    expect(errors).toEqual([]);
  });

  test(`${proto}: fps while panning and zooming ~10k pods`, async ({ page }) => {
    await open(page, proto, "dark");
    const r = await page.evaluate(
      () =>
        new Promise<{ fps: number; p95: number; marks: number }>((resolve) => {
          const lab = window.__lab!;
          const start = performance.now(), from = lab.draws.length;
          let frames = 0;
          const tick = (now: number) => {
            frames++;
            const t = now - start;
            lab.pan(4, 2.5);
            lab.zoom(t < 1500 ? 1.012 : 1 / 1.012);
            if (t < 3000) requestAnimationFrame(tick);
            else {
              const d = lab.draws.slice(from).sort((a, b) => a - b);
              resolve({ fps: frames / (t / 1000), p95: d[Math.floor(d.length * 0.95)] || 0, marks: lab.marks });
            }
          };
          requestAnimationFrame(tick);
        })
    );
    expect(r.marks).toBeGreaterThan(5000);
    metrics[`lab_${proto}_fps`] = Math.round(r.fps * 10) / 10;
    metrics[`lab_${proto}_draw_p95_ms`] = Math.round(r.p95 * 100) / 100;
  });
}

test.afterAll(() => {
  const prev = fs.existsSync(METRICS) ? JSON.parse(fs.readFileSync(METRICS, "utf8")) : {};
  fs.writeFileSync(METRICS, JSON.stringify({ ...prev, ...metrics }, null, 2) + "\n");
});
