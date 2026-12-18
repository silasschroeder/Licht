# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `make verify` — the merge gate: go vet, `go test -race`, `tsc --noEmit`, vitest, `next build`, Playwright smoke (needs the kind cluster), perf budgets. Prints a PASS/FAIL table; `SKIP_E2E=1` skips Playwright.
- `make kind-up` / `kind-scale` / `kind-reset` — kind cluster `licht-dev` with demo workloads; `kind-scale` adds 100 kwok fake nodes + 10k fake pods (`scripts/kind-env.sh`).
- `make run` — build static frontend + Go binary, serve on `:8080` against the cluster (`API_PORT` overrides).
- `make bench` / `make perf-record` — Go benchmarks into `perf/go-bench.txt`, metrics appended to `perf/history.jsonl`; budgets in `perf/budgets.json`.
- Single Go test: `cd go && go test -race -run TestFetchPods ./handlers/`
- Single vitest: `cd frontend && npx vitest run lib/health.test.ts`
- Single e2e: `cd frontend && npx playwright test e2e/smoke.spec.ts` (builds and starts the Go server on `E2E_PORT`, default 18080; run `npm run build` first)

Project skills in `.claude/skills/` (`licht-kind-env`, `licht-verify`, `licht-perf`, `licht-report`, ...) contain the exact procedures. Use them instead of improvising.

## Architecture

One Go binary (`go/main.go`) serves both the REST/SSE API under `/api` and the Next.js **static export** (`frontend/out`, path from `FRONTEND_DIR`) with an SPA fallback. The frontend calls the API same-origin (`API_BASE = ""`), so there is no Next dev proxy. To see UI changes against real data, build and run the Go server.

- **Kube config**: in-cluster ServiceAccount first, then the standard kubeconfig loading rules (`$KUBECONFIG`, then `~/.kube/config`).
- **Handlers** (`go/handlers/`): list endpoints use `MakeResourceHandler(client, FetchX)`. Each `FetchX` (`fetchers*.go`) maps k8s objects to slim summary structs, so summaries lack labels, owners and selectors. Writes live in `actions.go` (delete/scale/restart) and `yaml.go` (get/apply/create). `watch_multi.go` (`/api/watch/stream`) streams full objects of many kinds as SSE `MultiEvent{kind,type,object}`: a SYNC first, then deltas. Also `logs.go` (streaming), `exec.go` (websocket exec), `events.go`, `metrics.go`/`health.go` (metrics-server optional; degrades to "unavailable").
- **AI assistant** (`handlers/ai.go`): any OpenAI-compatible endpoint (`AI_ENABLED`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` in `go/config/env.go`). The model only *proposes* an action, parsed from the reply. The UI (`components/AIAssistant/runAction`) executes it after the user approves.
- **Frontend data**: `hooks/useKubernetesData.ts` does the initial REST fetches, then holds an EventSource on `/api/watch/stream` and keeps a `ResourceData` map. Views (`components/*`) are pure consumers. `lib/health.ts#deriveProblems` is the single definition of "broken" (HealthView uses it).
- **Theming**: CSS custom properties in `frontend/styles/tokens.css`. Dark mode is `[data-theme="dark"]` on `<html>`, toggled by `hooks/useTheme.ts`. Use tokens, never hard-coded colours, and dark mode must work everywhere.
- **Deploy**: Helm chart `deploy/helm/licht` (ClusterRole verbs in `rbac.verbs`). The Dockerfile builds the frontend, then Go, into a distroless image.

## Autonomous-run conventions

- `agent/` holds run state (`status.json`, `backlog.json`, `feedback.json`, `progress.md`; schema in `agent/README.md`) and the run dashboard (`agent/dashboard/server.mjs`, port 7777).
- Kubernetes access is only to kind clusters named `licht-*`. Always pass `--context kind-licht-dev`. Never set or override the kubeconfig (a guard hook enforces this).
- Git: work on `agent/<topic>` branches cut from `agent/integration`. Push only `git push [-u] origin agent/<branch>`. Use conventional commits. Every new dependency gets a line in `docs/decisions.md`.
