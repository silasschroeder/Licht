# Licht

A modern, real-time Kubernetes dashboard with an intuitive visual interface.

![Version](https://img.shields.io/badge/version-1.0.1-blue)
![Go](https://img.shields.io/badge/Go-1.21+-00ADD8?logo=go&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-15-black?logo=next.js&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

## Overview

Licht ("light" in German) is a lightweight Kubernetes dashboard that provides real-time visibility into your cluster resources. Its Home view is a treemap of the whole cluster with problems pinned first, backed by resource views, logs, exec, safe write actions, a lint view and an optional AI-ops agent.

### Key Features

- **Real-time updates**: one SSE stream (`/api/watch/stream`) feeds every view. A full sync first, then deltas.
- **Cluster map**: the Home view is a treemap of the whole cluster and the only cluster view. Group it by **Workloads** (namespace > workload > pod), **Nodes** (pods per node) or **Apps** (across namespaces, by `app.kubernetes.io/part-of`, then `app.kubernetes.io/instance`, then the Helm release). Problems are pinned first, `/` searches, Enter or click opens the resource drawer, and the side panel shows an impact path. Works at 10k pods.
- **Resource views**: Pods, Deployments, Services, ReplicaSets, StatefulSets, DaemonSets, Jobs, CronJobs, Namespaces, Nodes, PVCs, PVs, StorageClasses, Ingresses, HPAs, ConfigMaps, Secrets, plus read-only **RBAC** (ServiceAccounts, Roles, ClusterRoles, RoleBindings, ClusterRoleBindings), **Custom Resources** (CRD discovery, list and YAML) and **Helm releases**. Grid, table and topology modes where they apply.
- **Label selectors**: filter tables with `app=web,tier!=db` style selectors (server-side `labelSelector`, validated in the client).
- **Events feed**: cluster-wide events with a type filter and links to the involved object; per-resource Events tab in the drawer.
- **Logs**: previous container, timestamps, since, tail, text/regex search with highlight and match count, and a server-side full-log download (truncation is shown).
- **Exec**: interactive pod terminal over websocket (same-origin only).
- **Actions**: scale, restart, delete, create/apply YAML, Deployment rollout history with rollback (server dry-run first), node cordon/uncordon and drain (Eviction API with dry-run and a confirm dialog).
- **Health**: node and pod problems from one definition (`lib/health.ts#deriveProblems`), CPU/memory from metrics-server when present (degrades to "unavailable").
- **Lint**: read-only best-practice checks over the live data: privileged containers, running as root, unpinned (`:latest`) images, no requests, no limits, no readiness or liveness probe, single replica, Services selecting nothing.
- **Read-only mode**: `readOnly=true` makes the server reject writes with 403, and the UI hides write controls based on `GET /api/capabilities`.
- **AI assistant** (optional) and **AI-ops agent**: see [AI](#ai).
- **Quick search**: Cmd+K across all resources. Light and dark themes everywhere.

Screenshots: [treemap light](docs/ui/integrated-treemap-light.png), [treemap dark](docs/ui/integrated-treemap-dark.png), [apps light](docs/ui/integrated-apps-light.png), [apps dark](docs/ui/integrated-apps-dark.png), [lint light](docs/ui/lint-light.png), [lint dark](docs/ui/lint-dark.png), [AI-ops light](docs/ui/ops-light.png), [AI-ops dark](docs/ui/ops-dark.png).

![Cluster map, light](docs/ui/integrated-treemap-light.png)
![Cluster map, dark](docs/ui/integrated-treemap-dark.png)

Design and scope notes: [docs/parity-matrix.md](docs/parity-matrix.md) (feature coverage against other dashboards), [docs/ui-research.md](docs/ui-research.md) (why a treemap), [docs/decisions.md](docs/decisions.md) (decisions and new dependencies).

## Architecture

```
                 Licht Pod (one container, port 8080)
┌─────────────────────────────────────────────┐     ┌─────────────────┐
│   Go binary                                  │     │   Kubernetes    │
│   serves static Next.js frontend  +  REST/SSE│◄───►│   API Server    │
│   (authenticates via its ServiceAccount)     │     │                 │
└─────────────────────────────────────────────┘     └─────────────────┘
         ▲
         │ Service / Ingress / port-forward
       Browser
```

- **Frontend**: Next.js 15 with React 19, Framer Motion animations, CSS Modules, built as
  a static export and served by the Go binary
- **Backend**: Go with Gorilla Mux and Kubernetes client-go, authenticating in-cluster via
  its ServiceAccount
- **Communication**: REST API + SSE for real-time streaming

## Getting Started

Licht runs **inside** the cluster it monitors. It authenticates with its own
ServiceAccount, so there is no login and no credentials to paste. Deploy it with Helm and
open the dashboard.

### Prerequisites

- A Kubernetes cluster and `kubectl` access to it
- Helm 3+
- A built Licht image (see [Building the image](#building-the-image)), or the published
  `ghcr.io/silasschroeder/licht` image

### Deploy with Helm

```bash
helm install licht ./deploy/helm/licht --namespace licht --create-namespace
```

This installs a Deployment, a Service, a ServiceAccount, and a ClusterRole (and binding)
granting read and write on the resource types Licht manages. To run read-only, set
`readOnly=true` (server returns 403 on every write, the UI hides write controls, and the ClusterRole drops write verbs, `pods/exec` and `*/scale`) (see [Security](#security-considerations)).

Reach the dashboard with a port-forward:

```bash
kubectl -n licht port-forward svc/licht 8080:80
```

Then open [http://localhost:8080](http://localhost:8080).

To expose it outside the cluster, enable the Ingress:

```bash
helm upgrade licht ./deploy/helm/licht --namespace licht \
  --set ingress.enabled=true --set ingress.host=licht.example.com
```

> **Security.** Licht has no application login, and by default its ServiceAccount can read
> and modify cluster resources (including Secrets). Anyone who can reach the Service can do
> the same. Expose it only behind authentication you trust (Ingress auth, a VPN, or an auth
> proxy), and see [Security Considerations](#security-considerations) for the read-only
> option.

### Building the image

```bash
docker build -t ghcr.io/silasschroeder/licht:latest .
docker push ghcr.io/silasschroeder/licht:latest
```

The image is a single container: a multi-stage build compiles the Next.js frontend to a
static export and the Go backend to a binary, and the binary serves both the API and the
static frontend on port 8080.

### Local development

Outside a cluster the backend falls back to your kubeconfig (`$KUBECONFIG`, then
`~/.kube/config`), so it runs locally against any cluster you can reach. The repo ships a
kind setup:

```bash
make kind-up      # kind cluster "licht-dev" + demo workloads (deploy/demo/demo.yaml)
make kind-scale   # optional: 100 kwok fake nodes + 10k fake pods
make run          # build static frontend + Go binary, serve on http://localhost:8080
```

The frontend calls the API same-origin, so UI changes are viewed through `make run`. Always use a kind cluster named `licht-*` (`--context kind-licht-dev`).

## Project Structure

```
licht/
├── go/                     # Go backend
│   ├── config/             # Environment configuration
│   ├── handlers/           # HTTP handlers (factory pattern)
│   │   ├── factory.go      # Generic handler factory
│   │   ├── fetchers.go     # K8s resource fetchers
│   │   ├── watch_multi.go  # SSE multi-resource streaming
│   │   └── yaml.go         # YAML operations
│   └── main.go             # Router, in-cluster client, static serving
│
├── frontend/               # Next.js frontend
│   ├── app/                # Next.js app router
│   │   └── page.tsx        # Main dashboard
│   ├── components/         # React components
│   │   ├── ClusterMap/         # Home: the cluster treemap
│   │   ├── NamespaceCanvas/    # Namespace visualization
│   │   ├── ResourceExplorer/   # Grid/Table/Topology views
│   │   ├── ResourceDrawer/     # Detail slide-in panel
│   │   └── QuickFilter/        # Cmd+K search
│   ├── hooks/              # Custom React hooks
│   ├── lib/                # Utilities & animations
│   ├── styles/             # Design tokens
│   └── types/              # TypeScript definitions
│
├── deploy/helm/licht/      # Helm chart
└── Dockerfile              # Single-image multi-stage build
```

## Supported Resources

| Resource | List | Watch | YAML | Writes |
|----------|------|-------|------|--------|
| Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs | yes | yes | yes | delete; scale/restart/rollback where they apply |
| Services, Ingresses, HPAs, ConfigMaps, Secrets, PVCs, PVs | yes | yes | yes | delete, edit/apply YAML |
| Namespaces | yes | yes | no | none |
| Nodes | yes | yes | no | cordon, uncordon, drain |
| StorageClasses | yes | no | no | none |
| ServiceAccounts, Roles, ClusterRoles, RoleBindings, ClusterRoleBindings | yes | yes | yes | none (read-only) |
| Custom resources (via CRDs) | yes | no | yes | none (read-only) |
| Helm releases | yes | no | no | none (read-only) |

All writes are subject to `readOnly` and to the ServiceAccount's RBAC.

## Configuration

### Backend Environment Variables

Defined in `go/config/env.go`.

| Variable | Description | Default |
|----------|-------------|---------|
| `API_PORT` | Port the server listens on | `8080` |
| `LOG_LEVEL` | Log verbosity | `info` |
| `FRONTEND_DIR` | Directory of the built static frontend | `./static` |
| `READ_ONLY` | Reject every write and exec with 403 (`true`, `1`, `t`; fails closed) | `false` |
| `AI_ENABLED` | Enable the AI assistant (needs `AI_BASE_URL` and `AI_MODEL`) | `false` |
| `AI_BASE_URL` | OpenAI-compatible endpoint, e.g. `https://api.openai.com/v1` | unset |
| `AI_MODEL` | Model name | unset |
| `AI_API_KEY` | API key (Helm reads it from an existing Secret) | unset |
| `AI_MAX_TOKENS` | Max tokens per reply | `1024` |
| `AI_PROVIDER` | `mock` selects the canned offline provider (tests, eval); empty is OpenAI-compatible | unset |
| `AUDIT_LOG` | Append-only JSONL file for AI-ops writes | `./licht-audit.jsonl` |
| `OPS_VERBS` | Write verbs the AI-ops agent may use (`patch,create,update,delete` subset) | unset = no extra cap |
| `POD_NAMESPACE` / `OPS_STATE_NAMESPACE` | Namespace of the AI-ops state Secret (settings, last 200 audit entries, rollback snapshots); Helm sets `POD_NAMESPACE` | unset |
| `OPS_STATE_SECRET` | Name of that Secret | `licht-ops-state` |
| `OPS_STATE_DIR` | Local dev alternative: directory for a 0600 state file (keep it outside the repo) | unset = memory only |

In-cluster authentication (the ServiceAccount token and cluster CA) is mounted by
Kubernetes automatically. There is nothing to configure for it.

Helm values are in `deploy/helm/licht/values.yaml`:

| Value | Purpose |
|-------|---------|
| `image`, `replicaCount`, `service`, `ingress`, `resources`, `logLevel` | The usual deployment settings |
| `readOnly` | Read-only server, UI and ClusterRole (no write verbs, `pods/exec` or `*/scale`) |
| `rbac.verbs` | Verbs on every managed type. Default `[get, list, watch, create, update, patch, delete]`; use `[get, list, watch]` for read-only. `pods/eviction` (drain) needs both `create` and `delete` |
| `rbac.customResources.apiGroups` | API groups whose custom resources may be listed. Default `[]` (CRD discovery works, instances need groups named). Do not use `["*"]` |
| `ops.verbs` | Verbs the AI-ops agent may use. Default `[patch, update]`; intersected with `rbac.verbs`, never widens the ClusterRole |
| `ops.persistence.enabled`, `.secretName` | Persist ops state in one Secret in the release namespace, with a Role limited to that Secret. Default on |
| `auditLog.mountPath`, `.sizeLimit` | emptyDir for the audit log. Ephemeral |
| `ai.enabled`, `.baseURL`, `.model`, `.maxTokens`, `.existingSecret`, `.existingSecretKey` | Optional AI assistant. The key comes from a Secret you create |

### AI-ops agent permissions

The AI-ops agent (incident watcher that proposes fixes) may only use a write verb when
all three caps allow it:

1. **Ops settings** in the UI (enabled actions, auto-apply namespaces).
2. **`ops.verbs`** in the Helm values (env `OPS_VERBS`, comma-separated), intersected
   with `rbac.verbs`. The server refuses any other verb on the agent's kinds
   (deployments, statefulsets, daemonsets, pods, configmaps). It never adds RBAC: the
   agent shares Licht's ServiceAccount, so a read-only `rbac.verbs` leaves it no writes. Default
   `[patch, update]`: patch fixes workloads, update rolls an agent change back. Add
   `create` (missing ConfigMaps) or `delete` (pods) only if you want them; `[]`
   disables agent writes. Unset locally means no extra cap.
3. **Real RBAC.** Before a proposal is shown and again before every write (approval
   and auto-apply alike), Licht asks the API server with a SelfSubjectAccessReview for
   the exact verb, resource and namespace (cached for 30 s). A denied action is shown as
   "not permitted by RBAC" and cannot be approved or auto-applied. A failed review
   counts as denied.

`readOnly: true` drops all agent writes. `GET /api/ops/settings` returns the effective
permissions (`verbCeiling`, `permissions[]`), and the Ops settings tab shows them.


## AI

Both features are optional. The assistant needs `AI_ENABLED=true` with `AI_BASE_URL` and `AI_MODEL`. Any OpenAI-compatible endpoint works (cloud or a local Ollama, vLLM or LM Studio). `AI_PROVIDER=mock` runs offline.

**Assistant.** Explains the selected object or the cluster. It only proposes an action; the UI runs it after you approve.

**AI-ops agent.** A watcher detects incidents (crash loops, OOM kills, image pull failures, failed probes, missing ConfigMaps, stuck rollouts), diagnoses them with the model or a rules fallback, and produces a proposal:

- Every proposal is validated and run through a server-side dry-run, and the UI shows the diff. Nothing is written without approval, except namespaces you explicitly put on the auto-apply allowlist (**empty by default**). Auto-apply is bounded: it only relaxes limits within caps, it never applies model-proposed image, command or env changes, and it re-checks the incident first.
- One-click approval in the Ops panel, with reject. Every write lands in an audit log with a rollback snapshot; rollback is a new dry-run plus approval.
- Settings (allowlist, enabled actions), the last 200 audit entries and rollback snapshots persist across restarts in one Secret (`<release>-ops-state`). Loaded state is treated as untrusted and re-validated. With persistence off, a restart loses them and the UI warns.
- Writes are capped three ways: Ops settings, `ops.verbs`, and real RBAC. Before a proposal is shown and again before every write, Licht asks the API server with a SelfSubjectAccessReview. A denied action cannot be approved or auto-applied.
- Secrets are redacted (env values with secret-like names, `secretKeyRef`, token-looking strings, URL credentials, last-applied annotation, Secret data) in everything sent to the model and shown in the diff.
- Cluster text (logs, events, annotations) goes to the model inside random `untrusted-data` tags, and the model's output is validated against an allowlist of kinds and fields, so an injected instruction cannot widen what the agent can change.

The eval suite (`make ai-eval`, seeded faults in `licht-faults`) scores detection, proposal, dry-run and resolution; the mock scores 8/8.

## Development

### Running Tests

```bash
make verify   # the merge gate (SKIP_E2E=1 skips Playwright): go vet, go test -race, tsc, vitest, build, Playwright smoke, perf budgets
make bench    # Go benchmarks (10k-pod fixtures), metrics into perf/
make ai-eval  # AI-ops fault scenarios on kind (mock provider by default)
```

### Building for Production

Build the container image (see [Building the image](#building-the-image)):

```bash
docker build -t ghcr.io/silasschroeder/licht:latest .
```

## Security Considerations

- Licht authenticates as its own ServiceAccount. By default its ClusterRole grants
  **read and write** (`get`/`list`/`watch`/`create`/`update`/`patch`/`delete`) on the
  resource types it manages, **including Secrets**, cluster-wide.
- There is no application login. Anyone who can reach the Service can read and modify
  those resources. Only expose Licht behind authentication you trust (Ingress auth, a VPN,
  or an auth proxy), and scope access with network policy.
- To run Licht read-only, set `readOnly: true` in the Helm values (or `READ_ONLY=true` locally). The server rejects all writes and exec with 403 and `GET /api/capabilities` tells the UI.
- CSRF: every non-GET `/api` route requires `Content-Type: application/json` (YAML types only on `POST /api/resource` and `PUT /api/yaml`; `DELETE` may omit it), so a cross-site form cannot trigger a write without a CORS preflight. The exec websocket requires a same-origin `Origin`.
- Custom resource listing is off until you name API groups in `rbac.customResources.apiGroups`.
- The AI-ops agent is capped by settings, `ops.verbs` and RBAC (see above) and redacts secrets before anything reaches the model.
- The pod runs as non-root with a read-only root filesystem and all capabilities dropped.

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License.

## Acknowledgments

- Built with [Next.js](https://nextjs.org/)
- Backend powered by [Go](https://golang.org/)
- Kubernetes client via [client-go](https://github.com/kubernetes/client-go)
- Animations by [Framer Motion](https://www.framer.com/motion/)
