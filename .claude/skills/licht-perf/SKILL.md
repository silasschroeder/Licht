---
name: licht-perf
description: Measure Licht performance (Go benchmarks, bundle size, frontend render metrics) and record baselines in perf/. Use before and after perf-sensitive changes.
---
# licht-perf

1. Record a baseline BEFORE changing code: `cd frontend && npm run build && cd .. && make perf-record`
   (runs `make bench` -> perf/go-bench.txt, then appends all metrics to perf/history.jsonl).
2. Compare with budgets: `node scripts/perf-check.mjs` (OVER lines fail; also part of `make verify`).
3. Go benchmarks: `BenchmarkXxx` in `go/handlers/*_test.go`; metric name `go_BenchmarkXxx_ms` (ns/op / 1e6).
   Scale fixture: `fakeScaleClient(b)` in go/handlers/bench_test.go (10k pods, 100 nodes, 20 ns).
4. Frontend render metrics: a Playwright spec may write `perf/out/frontend-metrics.json` (untracked, gitignored; `make verify` deletes it first) as flat `{ "name": number }`
   (e.g. `initial_load_ms`); perf-check merges it. `lab_*` metrics live in the tracked `perf/lab-metrics.json` (written only with `LAB_RECORD=1`, merged key by key); perf-check merges that too, with fresh `perf/out/` values winning.
   - FPS: count requestAnimationFrame callbacks over 3 s while panning/zooming, on `make kind-scale` data.
   - Baseline spec: `PERF_E2E=1 E2E_PORT=18xxx npx playwright test perf.spec.ts` (in frontend/, after build) writes the median of 3 runs;
     metrics: initial_load_ms, initial_sync_ms, pods_view_render_ms, home_fps, namespaces_view_fps, js_heap_mb, pods_api_*, watch_stream_sync_*.
5. New metric => budget in `perf/budgets.json` as `{ "max": n }` or `{ "min": n }` (qa-perf only); add `"e2e": true` if it only exists when PERF_E2E=1.
6. Report before -> after numbers in your final report as evidence.
