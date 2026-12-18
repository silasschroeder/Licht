# Changelog

## Unreleased

Everything below is new since `main` (the autonomous run, backlog items B-001 to B-030).

### Added

- Cluster map: treemap of the whole cluster as the Home view, grouped by Workloads, Nodes or Apps (cross-namespace, by `app.kubernetes.io/part-of`, then `instance`, then the Helm release). Problems pinned first, `/` search, impact path, keyboard navigation, 10k-pod tested (B-009, B-017, B-025, B-029).
- `GET /api/topology` compact cluster snapshot.
- Cluster lint view: privileged, root, unpinned images, no requests/limits, no readiness/liveness probe, single replica, Services selecting nothing (B-030).
- Read-only browsing of RBAC (ServiceAccounts, Roles, ClusterRoles, bindings), CRDs and custom resources (generic table and YAML drawer, dynamic client), Helm releases and StorageClasses (B-011, B-015, B-016, B-021).
- Cluster-wide events feed (`GET /api/events/all`) with type filter and object drawer links (B-021).
- Label-selector filtering on resource tables (server-side `labelSelector`, client validator) (B-021).
- Logs: previous container, timestamps, since, tail, text/regex search with highlight and count, server-side full-log download with a truncation note (B-010, B-021).
- Deployment rollout history and rollback with dry-run (B-012).
- Node cordon, uncordon and drain through the Eviction API with server dry-run, confirm dialog and RBAC checks (B-021).
- Read-only mode (`READ_ONLY`, Helm `readOnly`) and `GET /api/capabilities`; the UI hides write controls (B-013).
- AI-ops agent (B-006, B-007): incident watcher (crash loops, OOM, image pull, probes, failed rollouts, missing ConfigMaps), diagnosis, proposals with server-side dry-run and diff, one-click approval and reject, allowlisted auto-apply (empty by default, bounded), audit log, rollback, Ops panel with problem queue.
- AI-ops persistence of settings, last 200 audit entries and rollback snapshots in one Secret, with a namespaced get/update Role and a warning banner when off (B-018).
- AI-ops verb cap: effective permissions per kind via SelfSubjectAccessReview and `ops.verbs`; RBAC-denied proposals are shown and cannot be approved (B-019).
- `AI_PROVIDER=mock` offline provider, `AUDIT_LOG`, `OPS_VERBS`, `OPS_STATE_*` settings; AI fault eval suite (`make ai-eval`, skill `licht-ai-faults`) scoring 8/8 with the mock (B-008).
- Provider-agnostic AI assistant (explain, propose with approval).
- Pod exec terminal, resource creation, delete/scale/restart, events tab, pod metrics with graceful fallback, PVC/PV/Ingress/HPA/ConfigMap/Secret views.
- Dev tooling: kind environment with kwok fake nodes (`make kind-up`, `kind-scale`), `make verify` gate, perf baselines and budgets (`make bench`, `perf-record`), run dashboard (`agent/dashboard`), project skills (B-001, B-004, B-014).
- Docs: `docs/parity-matrix.md`, `docs/ui-research.md`, `docs/decisions.md` (B-002, B-003).

### Changed

- The frontend `app/page.tsx` is split into dashboard modules (B-005).
- Kubeconfig fallback outside the cluster (`$KUBECONFIG`, then `~/.kube/config`).
- `make verify` leaves the git tree clean and no longer rewrites tracked perf and evidence files (B-024).
- AI-ops: async diagnosis with timeout and retry, stale-OOM detection, no re-proposal of applied fixes, crash-loop detection ignores clean exits and terminating pods.
- Helm: `ops.verbs` is intersected with `rbac.verbs` and never widens the ClusterRole; `customResources.apiGroups` defaults to `[]`; `pods/eviction` needs both `create` and `delete`; writable emptyDir for the audit log.
- kwok runs in-cluster so fake nodes survive context changes.
- Playwright retries once on the shared 10k-pod cluster; flakes stay reported.
- Fixed: Exec terminal closing on open, metrics RBAC, SPA fallback probing `<FRONTEND_DIR>.html`, RBAC lists failing soft, drawer Logs/Exec only for Pods, cluster-scoped namespace filter, `READ_ONLY` parsing (`TRUE`/`1` now fail closed).

### Security

- CSRF: all non-GET `/api` routes require `application/json` (YAML types only on create and apply); node write endpoints included. The exec websocket requires a same-origin `Origin` (B-027).
- Drain (`pods/eviction`) is gated on `create` and `delete` in `rbac.verbs` (B-027).
- AI-ops hardening: secret redaction of prompts, diffs, args, URLs and headers; prompt-injection tagging of untrusted cluster text; model-proposed image, command and env changes never auto-apply; probe and resources patches restricted; only controller-owned ReplicaSets map pods to a Deployment; persisted snapshots re-validated and bounded to the patch allowlist and agent-created ConfigMaps; rollback of an agent-created object honours the delete setting.
- Fake credentials in tests are built at runtime and `.gitguardian.yaml` ignores test paths (B-028).
- Custom resource listing is opt-in per API group; `READ_ONLY` fails closed.

### Removed

- The classic cluster Home overview and its view switch. The treemap is the only cluster view (B-026).
- Stale plan documents.
