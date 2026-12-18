// Frontend + API perf baselines against the live (ideally 10k-pod) licht-dev cluster.
// Opt-in: PERF_E2E=1 (takes ~1 min). Writes perf/out/frontend-metrics.json (untracked) (flat {name:number}, median of RUNS).
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RUNS = 3;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const round = (n: number) => Math.round(n * 100) / 100;

// Counts rAF callbacks while the wheel scrolls over the page for 3 s.
async function fps(page: Page): Promise<number> {
  await page.mouse.move(700, 450);
  const counting = page.evaluate(
    () =>
      new Promise<number>((res) => {
        let n = 0;
        const t0 = performance.now();
        const tick = () => (performance.now() - t0 < 3000 ? (n++, requestAnimationFrame(tick)) : res(n / 3));
        requestAnimationFrame(tick);
      })
  );
  for (let i = 0; i < 90; i++) {
    await page.mouse.wheel(0, i % 30 < 15 ? 120 : -120);
    await page.waitForTimeout(30);
  }
  return counting;
}

async function oneRun(page: Page, expectedPods: number) {
  // Records when the Pods rail badge first shows data and when it reaches the full count.
  await page.addInitScript((want) => {
    const w = window as any;
    w.__first = 0;
    w.__full = 0;
    new MutationObserver(() => {
      const el = document.querySelector('button[title="Pods"]');
      const n = parseInt(el?.textContent?.replace(/^\D+/, "").replace(/\D+$/, "") || "0", 10) || 0;
      if (n > 0 && !w.__first) w.__first = performance.now();
      if (n >= want && !w.__full) w.__full = performance.now();
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, Math.floor(expectedPods * 0.99));
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__full > 0, undefined, { timeout: 60_000 });
  const m: Record<string, number> = {};
  m.initial_load_ms = await page.evaluate(() => (window as any).__first);
  m.initial_sync_ms = await page.evaluate(() => (window as any).__full);
  await page.waitForTimeout(1000); // let the SSE SYNC burst settle

  m.home_fps = await fps(page);

  m.pods_view_render_ms = await page.evaluate(
    () =>
      new Promise<number>((res) => {
        const t0 = performance.now();
        (document.querySelector('button[title="Pods"]') as HTMLButtonElement).click();
        const poll = () =>
          document.querySelector('table[aria-label="pods table"] tbody tr')
            ? requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0)))
            : requestAnimationFrame(poll);
        poll();
      })
  );

  await page.locator('button[title="Namespaces"]').click();
  await page.waitForTimeout(1000);
  m.namespaces_view_fps = await fps(page);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const perf = await cdp.send("Performance.getMetrics");
  m.js_heap_mb = perf.metrics.find((x) => x.name === "JSHeapUsedSize")!.value / 1048576;
  return m;
}

test("frontend perf baselines", async ({ browser, request, baseURL }) => {
  test.skip(!process.env.PERF_E2E, "set PERF_E2E=1 to run perf baselines");
  test.setTimeout(300_000);

  // API payload + latency (median of RUNS).
  const t: Record<string, number[]> = { pods_api_ms: [], pods_api_mb: [], watch_stream_sync_ms: [], watch_stream_sync_mb: [] };
  let expectedPods = 0;
  for (let i = 0; i < RUNS; i++) {
    let t0 = performance.now();
    const body = await (await request.get("/api/pods")).body();
    t.pods_api_ms.push(performance.now() - t0);
    t.pods_api_mb.push(body.length / 1048576);
    expectedPods = JSON.parse(body.toString()).length;

    // Stream is "synced" once no byte arrives for 500 ms (the SSE stream has no end marker for SYNC).
    t0 = performance.now();
    const ac = new AbortController();
    const res = await fetch(`${baseURL}/api/watch/stream`, { signal: ac.signal });
    const reader = res.body!.getReader();
    let bytes = 0, last = performance.now();
    for (;;) {
      const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 500))]);
      if (r === null) break;
      if (r.done) break;
      bytes += r.value.length;
      last = performance.now();
    }
    ac.abort();
    t.watch_stream_sync_ms.push(last - t0);
    t.watch_stream_sync_mb.push(bytes / 1048576);
  }
  expect(expectedPods).toBeGreaterThan(0);

  const runs: Record<string, number[]> = {};
  for (let i = 0; i < RUNS; i++) {
    const ctx = await browser.newContext({ baseURL, viewport: { width: 1400, height: 900 }, colorScheme: "dark" });
    const m = await oneRun(await ctx.newPage(), expectedPods);
    await ctx.close();
    for (const [k, v] of Object.entries(m)) (runs[k] ||= []).push(v);
  }

  const out: Record<string, number> = { pods_count: expectedPods };
  for (const [k, v] of Object.entries({ ...t, ...runs })) out[k] = round(median(v));
  console.log(JSON.stringify({ out, raw: { ...t, ...runs } }));
  const outDir = join(__dirname, "../../perf/out");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "frontend-metrics.json"), JSON.stringify(out, null, 2) + "\n");
});
