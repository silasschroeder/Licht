---
name: licht-verify
description: Run the full Licht gate (go vet, go test -race, tsc, vitest, build, Playwright smoke, perf budgets) and read the PASS/FAIL table. Required before any merge to agent/integration.
---
# licht-verify

1. Cluster must be up for e2e: `make kind-up` (see licht-kind-env). Without a cluster: `SKIP_E2E=1 make verify` (not valid for sign-off).
2. In a fresh worktree first: `cd frontend && npm ci` (once).
3. Run `make verify` from the repo root (~40 s). Last line is `VERIFY PASS` or `VERIFY FAIL`.
   - Table columns: CHECK RESULT DETAIL; a failing check prints its log tail and log path.
   - Result JSON: `perf/last-verify.json` (orchestrator copies it into agent/status.json verify[]).
4. e2e uses port 18080; when others may verify in parallel use `E2E_PORT=18xxx make verify`.
5. Add e2e specs under `frontend/e2e/*.spec.ts` (Playwright; baseURL is the Go server serving `frontend/out` against licht-dev). Vitest ignores `e2e/`.
6. Slow perf spec: `frontend/e2e/perf.spec.ts` (~1 min, needs `make kind-scale` 10k pods) only runs with `PERF_E2E=1 make verify`.
   Without it, budgets flagged `"e2e": true` print `skip`; every other budgeted metric that was not measured prints `MISSING` and FAILs.
   verify also runs `make bench` (fresh go numbers; perf/go-bench.txt is untracked) and `node --test scripts/perf-check.test.mjs`.
7. verify must leave the git tree clean: run outputs go to gitignored paths (`perf/out/`, `perf/last-verify.json`, `perf/go-bench.txt`), and the last check `tree-clean` FAILs (listing files) if verify changed anything tracked. Specs that rewrite tracked artefacts are opt-in: `LAB_RECORD=1` (docs/ui screenshots + perf/lab-metrics.json), `EVIDENCE=1` (docs/evidence PNGs from crd.spec.ts). Never write tracked files unconditionally from a spec.
8. Never weaken a test or budget to get green. `perf/budgets.json` is changed only by qa-perf.
