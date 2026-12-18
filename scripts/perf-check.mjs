// Measures cheap perf metrics and compares with perf/budgets.json.
// Metrics: frontend static JS size (KB), largest route JS chunk (KB), Go benchmarks from perf/go-bench.txt if present.
// Usage: node scripts/perf-check.mjs [--record]   (--record appends to perf/history.jsonl)
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";

const root = process.env.PERF_ROOT || new URL("..", import.meta.url).pathname; // PERF_ROOT: tests only
const out = join(root, "frontend/out");
const budgets = JSON.parse(readFileSync(join(root, "perf/budgets.json"), "utf8"));

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const metrics = {};
if (existsSync(out)) {
  const js = walk(out).filter((f) => f.endsWith(".js")).map((f) => statSync(f).size);
  metrics.bundle_js_total_kb = Math.round(js.reduce((a, b) => a + b, 0) / 1024);
  metrics.bundle_js_max_chunk_kb = Math.round(Math.max(0, ...js) / 1024);
}
// Go benchmarks: perf/go-bench.txt is written by `make bench`; ns/op per benchmark.
const bench = join(root, "perf/go-bench.txt");
if (existsSync(bench)) {
  for (const m of readFileSync(bench, "utf8").matchAll(/^(Benchmark\S+?)(?:-\d+)?\s+\d+\s+([\d.]+) ns\/op/gm)) {
    metrics[`go_${m[1]}_ms`] = +(Number(m[2]) / 1e6).toFixed(3);
  }
}
// perf/lab-metrics.json: tracked record of /lab prototype numbers (written only with LAB_RECORD=1); fresh run output wins.
// perf/out/frontend-metrics.json: untracked, written by the Playwright perf spec (PERF_E2E=1); verify clears it first.
for (const f of ["perf/lab-metrics.json", "perf/out/frontend-metrics.json"]) {
  const p = join(root, f);
  if (existsSync(p)) Object.assign(metrics, JSON.parse(readFileSync(p, "utf8")));
}

let fail = false;
// A budgeted metric that was not measured is a failure, never a silent pass.
// Budgets marked "e2e": true come from the opt-in Playwright perf spec and are SKIPped unless PERF_E2E=1.
for (const [k, b] of Object.entries(budgets)) {
  if (k.startsWith("_") || k in metrics) continue;
  if (b.e2e && !process.env.PERF_E2E) { console.log(`  skip ${k} (e2e metric; set PERF_E2E=1)`); continue; }
  fail = true;
  console.log(`  MISSING ${k} (budgeted but not measured)`);
}
for (const [k, v] of Object.entries(metrics)) {
  if (k.startsWith("_")) continue;
  const b = budgets[k];
  const ok = b === undefined || (b.max !== undefined ? v <= b.max : v >= b.min);
  if (!ok) fail = true;
  console.log(`  ${ok ? "ok  " : "OVER"} ${k} = ${v}${b ? `  (budget ${b.max !== undefined ? "<= " + b.max : ">= " + b.min})` : "  (no budget)"}`);
}
if (process.argv.includes("--record")) {
  const commit = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim();
  appendFileSync(join(root, "perf/history.jsonl"), JSON.stringify({ ts: new Date().toISOString(), commit, metrics }) + "\n");
}
process.exit(fail ? 1 : 0);
