---
name: licht-ai-faults
description: Seed or clear the AI-ops fault scenarios (namespace licht-faults) on the licht-dev kind cluster and run the AI-ops eval (mock provider by default) that scores detection, proposal, dry-run and resolution into perf/ai-eval.json. Use when changing go/handlers/ops*.go, the mock, or the scenarios.
---
# licht-ai-faults

Scenarios: `deploy/faults/<name>.yaml` (+ optional `<name>.base.yaml` healthy revision rolled out first).
Each is a Deployment `<name>` in namespace `licht-faults`, labelled `licht.dev/fault=<name>`.
Expectations (detect kinds, allowed fix classes, resolvable, injection) live only in
`deploy/faults/scenarios.yaml`, never in the manifests (the model would see them).
Runner: `go/cmd/ops-eval` (in-process `handlers.Ops` + real `/api/ops/*` handlers + real kube writer,
pinned to context `kind-licht-dev`; it writes only to `licht-faults`).

Prereq: cluster up (`licht-kind-env` skill). Images used are cached on the node:
`nginx:1.27-alpine`, `busybox:1.36`, `registry.k8s.io/pause:3.10` (all `IfNotPresent`).
kwok nodes are tainted NoSchedule, so fault pods land on the real kind node.

1. Seed for manual poking (UI: `make run`, Ops view): `make faults-seed`
   - one scenario: `cd go && go run ./cmd/ops-eval seed -only probe-port`
   - inspect: `kubectl --context kind-licht-dev -n licht-faults get deploy,pods`
2. Clear: `make faults-clear` (deletes namespace `licht-faults`, waits).
3. Eval with the mock: `make ai-eval` (~40 s). It clears, seeds, waits for symptoms, diagnoses via
   `POST /api/ops/diagnose`, checks fix class + target + server-side dry-run, applies resolvable fixes via
   `POST /api/ops/apply` (approval simulated, licht-faults only), waits for the Deployment to be ready and
   the incident resolved, then deletes `licht-faults`. Last line: `AI-EVAL <passed>/<total> passed`.
   - flags via `EVAL_ARGS`: `-only a,b`, `-apply=false` (no writes), `-keep` (leave namespace), `-timeout 3m`.
4. Results: `perf/ai-eval.json` (`{ts, commit, provider, passed, total, rate, scenarios:[{name, detected,
   incident, source, fixClass, fixOk, dryRunOk, resolved, passed, notes}]}`) and one appended line in
   `perf/ai-eval-history.jsonl`. Commit both. `resolved: null` = advice-only or not applied.
   `source` says who produced the final proposal (mock | llm | rules fallback).
5. Real provider (only when the orchestrator schedules it; costs money):
   ```
   AI_ENABLED=true AI_BASE_URL=https://.../v1 AI_MODEL=<model> AI_API_KEY=<key> AI_MAX_TOKENS=800 \
     EVAL_PROVIDER=real make ai-eval
   ```
   Cost cap: exactly one model call per scenario (auto-apply is off), so at most 8 calls x
   (~4k prompt tokens + AI_MAX_TOKENS output). Lower further with `EVAL_ARGS="-only bad-image,oom-killed"`.
   Never leave AI_PROVIDER=mock set in that shell (the runner refuses).
6. Adding a scenario: write `deploy/faults/<name>.yaml` (Deployment `<name>`, label, `imagePullPolicy:
   IfNotPresent`, cached image), add an entry to `scenarios.yaml`, extend `mockLLM` in
   `go/handlers/ops_agent.go` if the class is new, add a case to `TestMockCoversScenarioClasses`, run
   `make ai-eval`.

Always finish with `make faults-clear` if you seeded by hand. Never touch other namespaces.
