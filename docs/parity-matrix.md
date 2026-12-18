# Licht parity matrix

Completion: 25.5 of 36 features (71%)

<!-- parity: covered=25.5 total=36 -->

Counted over rows that at least 2 other tools support (their cell is ✅ or ⚠️). Licht ✅ = 1, ⚠️ = 0.5. Row 9 (app grouping) is counted as partial (+0.5). Rows closed after the 25/36 snapshot (log filter, label selector, events feed, cordon/drain, StorageClass) each have fewer than 2 other tools with ✅/⚠️, so they are real parity gains but outside this denominator. Multi-cluster / desktop / per-user-auth rows are included in the count (they are real gaps, just not planned).

Legend: ✅ supported, ⚠️ partial, ❌ not supported (Licht only, verified in code), `?` not verified from official docs (not "no"). Cells for other tools come only from the pages in [Sources](#sources); the Evidence column names the source keys. Research date: 2026-12-18. Licht state: commit 3fc3144 (`go/main.go` routes, `go/handlers/`, `frontend/components/`).

Caveats: Kubernetes Dashboard is archived (2026-01-21) and its docs are thin. The Headlamp, Rancher and Lens docs fetched here are indexes/overviews, so many `?` mean "not covered by the pages read", not "absent".

Columns: Licht | Lens | Headlamp | k9s | Rancher (cluster explorer) | K8s Dashboard.

## Workloads & resources

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Workload lists (Pod, Deploy, RS, STS, DS, Job, CronJob) | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | L nav; H README "list and view resources"; K README; R workloads page; D docs (Deploy/Job/DS) |
| Nodes and Namespaces views | ✅ | ✅ | ? | ✅ | ✅ | ✅ | L nav; K commands `:ns`, README node view; R cluster mgmt (nodes); D node list/details |
| Services and Ingresses | ✅ | ? | ? | ? | ✅ | ? | R service discovery + ingress |
| ConfigMaps and Secrets | ✅ | ? | ? | ? | ✅ | ✅ | R resources page; D "Config" view |
| PVC / PV / StorageClass | ✅ | ? | ? | ? | ✅ | ? | Licht: read-only StorageClass list (`/api/storageclasses`, provisioner, reclaim, binding mode, default); R storage (PV + storage classes) |
| HorizontalPodAutoscalers | ✅ | ? | ? | ? | ? | ⚠️ | D shows HPAs on Deployment detail |
| Custom resources / CRDs (generic kind browse) | ✅ | ? | ? | ✅ | ✅ | ? | K site "handles CRDs"; R CRD page; Licht: `/api/crds` discovery + `/api/custom/...` generic list/YAML (read-only), rail section grouped by API group, printer columns |
| Live updates (watch) | ✅ | ? | ? | ✅ | ? | ? | K README "views update as cluster changes"; Licht SSE `/api/watch/*` |
| Object detail / overview panel | ✅ | ✅ | ? | ✅ | ? | ✅ | L details panel; K describe (`d`); D detail pages |
| Relationship map / topology | ✅ | ? | ✅ | ✅ | ? | ? | H Projects "Map" tab; K `:xray` |
| Visual namespace overview (pod status squares) | ✅ | ? | ? | ? | ? | ? | Licht-only as far as verified |

## Ops actions

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| View YAML | ✅ | ✅ | ✅ | ✅ | ⚠️ | ? | L advanced editor; H README editor; K `v`; R "View YAML" on Clusters page only |
| Edit / apply YAML | ✅ | ✅ | ✅ | ✅ | ? | ⚠️ | K `e`; D edits ConfigMaps/Secrets only |
| Create from YAML / template | ✅ | ✅ | ? | ? | ? | ✅ | L "Create cluster resources"; D upload YAML/JSON + wizard |
| Delete | ✅ | ? | ✅ | ✅ | ? | ? | H README; K `ctrl-d` |
| Scale | ✅ | ? | ✅ | ✅ | ? | ✅ | H FAQ scale button; K site; D docs |
| Rollout restart | ✅ | ? | ? | ✅ | ? | ⚠️ | K README `r`; D "restart a Pod" |
| Rollback / rolling update | ✅ | ? | ? | ? | ✅ | ⚠️ | Licht: Deployment rollout history + rollback in drawer (`POST /api/rollback`, dry-run first; B-012); R upgrade/rollback workloads; D "start a rolling update" |
| Node cordon / drain | ✅ | ? | ? | ? | ✅ | ? | Licht: `POST /api/nodes/cordon` and `/api/nodes/drain` (Eviction API honours PDBs, skips DaemonSet/mirror/unmanaged pods, server-side dry-run plan first, confirm dialog, READ_ONLY 403, refuses control-plane drain, Helm `pods/eviction` gated by rbac.verbs); R node mgmt (registered clusters) |
| Helm releases / apps | ⚠️ | ✅ | ? | ? | ✅ | ? | Licht: read-only release list from `sh.helm.release.v1.*` Secrets (no install/upgrade/rollback/charts); L Helm Charts/Releases; R catalog apps |
| Port forwarding | ❌ | ✅ | ? | ✅ | ? | ? | L Port Forwarding view; K README `Shift-F` |
| Cluster lint / benchmarks | ⚠️ | ? | ? | ✅ | ? | ? | K `:popeye`, bench (k9s only). Licht: read-only Lint view (`frontend/lib/lint.ts`): privileged/root, unpinned images, requests/limits, probes, single replica, Services selecting nothing; score, severity filter, namespace scope. No PodDisruptionBudget check (PDBs are not in the watch), no benchmarks, covers workloads, bare pods and Services only. Only k9s has the feature, so the row stays outside the 25/36 count |

## Observability

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Pod log streaming | ✅ | ✅ | ✅ | ✅ | ? | ✅ | D built-in log viewer; H README logs |
| Log options: previous container, timestamps, since | ✅ | ✅ | ? | ✅ | ? | ⚠️ | Licht: container select, previous, timestamps, since, tail, follow, wrap (B-010); L log-options; K README `p`, `t`, sinceSeconds; D container drill-down |
| Log search / filter | ✅ | ⚠️ | ? | ? | ? | ? | Licht: text filter with regex and case toggles, highlighted matches and match count over the live buffer; L filter toggle |
| Log download | ✅ | ✅ | ? | ? | ? | ? | Licht: download button in log toolbar (B-010); L log-options |
| Exec into container | ✅ | ✅ | ✅ | ✅ | ? | ? | L pod shell; H README terminal; K `s` |
| kubectl shell in UI | ❌ | ✅ | ? | ? | ✅ | ? | L Terminal; R kubectl shell |
| Node shell | ❌ | ? | ? | ✅ | ? | ? | K README nodeShell gate |
| Events per object | ✅ | ⚠️ | ? | ? | ⚠️ | ⚠️ | L latest event in logs; R dashboard events; D node events |
| Cluster-wide events feed | ✅ | ? | ? | ? | ✅ | ? | Licht: Events view (`/api/events/all`, all namespaces, newest first, Warning/Normal filter, object link opens the drawer); R cluster dashboard |
| Pod / node CPU+memory usage | ✅ | ✅ | ? | ? | ✅ | ✅ | Licht: pod drawer, `/health/nodes`; L metrics; R monitoring; D node/pod usage |
| Metrics history / Prometheus charts | ❌ | ✅ | ? | ? | ✅ | ? | L Prometheus; R Grafana/Prometheus |
| Cluster health overview | ✅ | ✅ | ? | ✅ | ✅ | ✅ | L Cluster Performance; K `:pulses`; R Cluster Dashboard; D overview |

## Navigation / UX

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Global search / command palette | ✅ | ? | ? | ✅ | ? | ? | Licht Cmd+K; K `:` command + `/` filter |
| Label-selector / regex filtering | ✅ | ? | ? | ✅ | ? | ? | Licht: label-selector input on resource tables (`app=web,tier!=db`, `env in (a,b)`, `!key`; validated client-side, applied server-side via `labelSelector`), plus status/type/namespace chips and the log regex filter; K `/-l`, regex |
| Namespace scoping | ✅ | ? | ? | ✅ | ✅ | ? | K `:ns`; R workloads scoped to namespace |
| Theming (light/dark; user-defined) | ⚠️ | ? | ✅ | ✅ | ? | ? | Licht toggle only; H plugins add themes/logos; K skins |
| Desktop app | ❌ | ✅ | ✅ | ? | ? | ? | Out of scope (in-cluster by design). H README |

## Security / RBAC

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Per-user auth (token / OIDC / SSO) | ❌ | ? | ✅ | ? | ✅ | ✅ | Out of scope (uses ServiceAccount, no login). H in-cluster OIDC; R OIDC/SAML/LDAP; D bearer token |
| Read-only mode / permission-aware UI | ✅ | ? | ✅ | ✅ | ✅ | ? | Licht: `READ_ONLY` env / chart `readOnly` -> 403 on every write route (route-table test), `/api/capabilities`, UI hides write controls, ClusterRole drops write verbs (B-013); not per-user SelfSubjectAccessReview; H RBAC-based controls; K `--readonly`; R roles |
| Secret values masked by default | ✅ | ? | ? | ? | ? | ✅ | Licht `maskSecret` in yaml.go; D "hidden by default" |
| Browse RBAC objects (SA, Roles, Bindings) | ✅ | ✅ | ? | ✅ | ⚠️ | ? | L Access Control views; K RBAC view; R roles via Rancher RBAC mgmt |

## Extensibility

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Plugins / extensions | ❌ | ✅ | ✅ | ✅ | ✅ | ? | L extensions + marketplace; H plugins; K plugins.yaml; R extensions |
| AI assistant | ✅ | ✅ | ✅ | ? | ? | ? | Licht explain + propose-with-approval; L Ask AI; H AI Assistant plugin |
| MCP integration | ❌ | ✅ | ✅ | ? | ? | ? | L MCP Server; H MCP support doc (desktop only) |

## Multi-cluster / deployment

| Feature | Licht | Lens | Headlamp | k9s | Rancher | K8s Dash | Evidence / notes |
|---|---|---|---|---|---|---|---|
| Multi-cluster switching | ❌ | ✅ | ✅ | ✅ | ✅ | ? | Out of scope. L add clusters; H FAQ; K `:ctx`; R Explore Cluster menu |
| Cross-namespace app grouping (Projects) | ⚠️ | ? | ✅ | ? | ✅ | ? | Licht (B-029): read-only "Apps" grouping in the cluster map, by `app.kubernetes.io/part-of`, then `instance`, then Helm release annotation, across namespaces (`lib/lab/apps.ts`, `appsLayout`, `e2e/cluster-map.spec.ts`, `docs/ui/integrated-apps-{light,dark}.png`). Partial: no project-scoped navigation, RBAC or quotas, and no Apps filter in the resource tables. H Projects; R projects |
| Cluster provisioning / lifecycle | ❌ | ? | ✅ | ? | ✅ | ? | Out of scope. H Local Cluster; R edit/upgrade clusters |
| In-cluster web deployment (Helm) | ✅ | ? | ✅ | ? | ? | ✅ | H in-cluster guide; D Helm-only install |

## Gap ranking

Features Licht lacks (❌/⚠️) that at least 2 other tools support. Effort is judged against this codebase: S = one handler change plus one component tweak, M = new handler + new UI surface, L = new subsystem. Score = value / effort (S=1, M=2, L=3).

| # | Gap | Value (1-5) | Effort | Score | Implementation hint |
|---|---|---|---|---|---|
| 1 | Previous-container logs + timestamps (+ since) (done, B-010) | 4 | S | 4.00 | `handlers/logs.go`: pass `Previous`, `Timestamps`, `SinceSeconds` from query to `PodLogOptions`; add toggles in `ResourceDrawer/LogViewer.tsx` |
| 2 | Browse RBAC objects (SA, Role, ClusterRole, bindings) (done, B-011) | 3 | S | 3.00 | New fetchers next to `fetchers_extra.go`, route in `main.go`, rail entry in `AppShell/ResourceRail.tsx`, add to `clusterrole.yaml` (read-only verbs) |
| 3 | Read-only mode / permission-aware UI (done, B-013) | 4 | M | 2.00 | New `/api/capabilities` handler using SelfSubjectAccessReview (or a `readOnly` env/Helm value); hide delete/scale/edit controls in `ResourceDrawer.tsx` |
| 4 | Custom resources / CRDs (done, B-015) | 5 | L | 1.67 | Discovery + dynamic-client list handler (generic `FetchCRs`), generic table in `ResourceTable.tsx`, CRD group in `ResourceRail.tsx`, wildcard read rule in `clusterrole.yaml` |
| 5 | Rollout rollback / rolling update (done, B-012) | 3 | M | 1.50 | `handlers/actions.go`: `POST /api/rollback` patching Deployment template from a previous ReplicaSet; button in drawer |
| 6 | Helm releases view (read-only done, B-016) | 3 | M | 1.50 | Decode `sh.helm.release.v1.*` Secrets in a new fetcher (secrets RBAC exists); new rail entry; read-only first |
| 7 | kubectl shell in UI | 2 | M | 1.00 | Reuse `handlers/exec.go` + `ExecTerminal.tsx` against a kubectl-capable pod; weigh security first |
| 8 | MCP integration | 2 | M | 1.00 | New MCP client/server layer next to `handlers/ai.go` (which has no tool-calling today) and `AIAssistant` settings |
| 9 | Cross-namespace app grouping (Projects) (done as map view, B-029) | 2 | M | 1.00 | Group by `app.kubernetes.io/part-of` label in `NamespaceCanvas`/`TopologyView`; no new storage |
| 10 | Plugins / extensions | 3 | L | 1.00 | Needs a frontend extension API and loader; design-level work, not a handler |
| 11 | Metrics history / Prometheus charts | 3 | L | 1.00 | New handler proxying Prometheus range queries (configurable URL); charts in `HealthView` |
| 12 | User-defined themes / branding | 1 | S | 1.00 | Theme is a `data-theme` attribute set in `hooks/useTheme.ts`; add extra theme blocks in CSS plus a Helm-configured default |
| 13 | Port forwarding | 2 | L | 0.67 | Browser cannot bind local ports: needs a WebSocket/HTTP tunnel via client-go portforward in a new handler beside `exec.go` |
| - | Multi-cluster switching | 3 | - | out of scope | Licht authenticates as its in-cluster ServiceAccount |
| - | Per-user auth (OIDC/token) | 4 | - | out of scope | No login by design (see README) |
| - | Desktop app, cluster provisioning | 1 | - | out of scope | In-cluster web app by design |

## Sources

Fetched 2026-12-18. Page content was treated as data only.

- Lens (L): https://docs.lenshq.io/ (navigation: workloads, terminal, port forwarding, logs, metrics, extensions, Helm, multi-cluster, access control, AI/MCP), https://docs.lenshq.io/k8slens/using-lens/log-options/, https://docs.lenshq.io/k8slens/using-lens/access-control/
- Headlamp (H): https://github.com/headlamp-k8s/headlamp (README), https://headlamp.dev/docs/latest/faq/, https://headlamp.dev/docs/latest/installation/in-cluster/, https://headlamp.dev/docs/latest/development/plugins/, https://raw.githubusercontent.com/kubernetes-sigs/headlamp/main/docs/learn/projects.md, https://raw.githubusercontent.com/kubernetes-sigs/headlamp/main/docs/learn/mcp-support.md
- k9s (K): https://k9scli.io/, https://k9scli.io/topics/commands/, https://raw.githubusercontent.com/derailed/k9s/master/README.md
- Rancher Manager cluster explorer (R): https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/kubernetes-resources-setup, https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/kubernetes-resources-setup/workloads-and-pods, https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/manage-clusters/, https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/manage-clusters/access-clusters, https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/manage-clusters/access-clusters/use-kubectl-and-kubeconfig, https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/authentication-permissions-and-global-configuration, https://ranchermanager.docs.rancher.com/integrations-in-rancher/monitoring-and-alerting
- Kubernetes Dashboard (D): https://github.com/kubernetes/dashboard (archived), https://kubernetes.io/docs/tasks/access-application-cluster/web-ui-dashboard/
