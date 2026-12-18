import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// Loads each /lab prototype on the live licht-dev cluster and checks render, find-broken and frame time.
// LAB_RECORD=1 also writes light/dark/zoomed screenshots to docs/ui/ and lab_* metrics to perf/frontend-metrics.json
// (off by default so `make verify` does not rewrite tracked files). Faults: kubectl apply -f scripts/lab-broken.yaml.
const ROOT = path.resolve(__dirname, "../..");
const SHOTS = path.join(ROOT, "docs/ui");
const METRICS = path.join(ROOT, "perf/frontend-metrics.json");
const PROTOS = ["treemap", "racks", "flow"] as const;
const RECORD = process.env.LAB_RECORD === "1";
const metrics: Record<string, number> = {};
const shot = (page: Page, name: string) => (RECORD ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : Promise.resolve());

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1440, height: 900 } });

async function open(page: Page, proto: string, theme: "light" | "dark", query = "") {
  await page.addInitScript((t) => localStorage.setItem("licht-theme", t), theme);
  await page.goto(`/lab/${proto}${query}`);
  await page.waitForFunction(() => window.__lab?.firstRenderMs !== undefined && window.__lab.marks > 0, null, { timeout: 20_000 });
  await page.waitForTimeout(250);
}

for (const proto of PROTOS) {
  test(`${proto}: renders live data, flags broken, reachable with n`, async ({ page }) => {
    if (RECORD) fs.mkdirSync(SHOTS, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await open(page, proto, "light");
    await shot(page, `${proto}-light`);

    await open(page, proto, "dark");
    metrics[`lab_${proto}_first_render_ms`] = Math.round(await page.evaluate(() => window.__lab!.firstRenderMs!));
    await shot(page, `${proto}-dark`);

    // find broken: summary flags it, Tab reaches the map, `n` focuses a broken item and opens its blast radius
    const nBroken = await page.evaluate(() => window.__lab!.broken.length);
    test.skip(nBroken === 0, "cluster has no broken workloads: kubectl --context kind-licht-dev apply -f scripts/lab-broken.yaml");
    await expect(page.getByTestId("broken-summary")).toContainText(/\d+ broken/);
    await page.getByTestId("lab-canvas").focus();
    await expect(page.getByTestId("lab-canvas")).toBeFocused();
    await page.keyboard.press("n");
    const { focusId, broken, focusAt } = await page.evaluate(() => ({ ...window.__lab! }));
    expect(broken).toContain(focusId);
    await expect(page.getByTestId("blast")).toBeVisible();
    metrics[`lab_${proto}_find_broken_ms`] = Math.round(focusAt!);
    await page.waitForTimeout(500);
    await shot(page, `${proto}-zoomed`);
    expect(errors).toEqual([]);
  });

  for (const [src, query] of [["live", ""], ["synthetic", "?synthetic=10000"]] as const)
  test(`${proto}: fps while panning and zooming (${src} data)`, async ({ page }) => {
    await open(page, proto, "dark", query);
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
    if (src === "synthetic") expect(r.marks).toBeGreaterThan(10000);
    expect(r.p95).toBeLessThan(16); // one 60 fps frame budget for the draw itself
    const key = src === "live" ? `lab_${proto}` : `lab_${proto}_synth10k`;
    metrics[`${key}_fps`] = Math.round(r.fps * 10) / 10;
    metrics[`${key}_draw_p95_ms`] = Math.round(r.p95 * 100) / 100;
    metrics[`${key}_marks`] = r.marks;
  });
}

// colour-blind evidence for the rubric: the zoomed broken view under simulated deficiencies (LAB_RECORD only)
test("colour-blind screenshots", async ({ page }) => {
  test.skip(!RECORD, "LAB_RECORD=1 only");
  const cdp = await page.context().newCDPSession(page);
  for (const [proto, type] of [["treemap", "deuteranopia"], ["racks", "protanopia"], ["flow", "achromatopsia"]] as const) {
    await cdp.send("Emulation.setEmulatedVisionDeficiency", { type: "none" });
    await open(page, proto, "light");
    await page.getByTestId("lab-canvas").focus();
    await page.keyboard.press("n");
    await page.waitForTimeout(500);
    await cdp.send("Emulation.setEmulatedVisionDeficiency", { type });
    await shot(page, `${proto}-${type}`);
  }
});

test.afterAll(() => {
  if (!RECORD) return;
  const prev = fs.existsSync(METRICS) ? JSON.parse(fs.readFileSync(METRICS, "utf8")) : {};
  fs.writeFileSync(METRICS, JSON.stringify({ ...prev, ...metrics }, null, 2) + "\n");
});
