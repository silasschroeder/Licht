---
name: licht-kind-env
description: Create, reset, seed or scale the licht-dev kind cluster and run Licht locally against it. Use before any task that needs a live cluster.
---
# licht-kind-env

Rules: only the kind cluster `licht-dev` (context `kind-licht-dev`). Never set/edit KUBECONFIG, never pass a kubeconfig flag, never touch other contexts. Always pass `--context kind-licht-dev` to kubectl. A guard hook blocks violations.

1. Ensure cluster + demo workloads (idempotent): `make kind-up`
   - demo: ns `shop` (deploy web x3 + svc, deploy api x2 + configmap), ns `data` (statefulset db + PVC, cronjob backup).
2. Scale dataset (100 kwok fake nodes, 20 ns x 500 = 10k fake pods): `make kind-scale`
   - check: `kubectl --context kind-licht-dev get pods -A --no-headers | wc -l` (~10020). Creation takes ~3 min.
   - kwok runs in-cluster as `kube-system/deploy/kwok-controller` (deploy/kwok/in-cluster.yaml, stages ConfigMap from deploy/kwok/stages.yaml), independent of the kubeconfig current-context. If fake nodes go NotReady, run `make kind-scale` again.
   - remove: `make kind-unscale`. Full reset: `make kind-reset`.
3. Run Licht locally (builds static frontend + Go binary): `API_PORT=8080 make run` -> http://localhost:8080
   - In a worktree use a free port (18081+) so parallel agents don't collide.
   - Backend uses in-cluster config when present, else the preset KUBECONFIG.
4. Deploy in-cluster is optional (helm chart deploy/helm/licht; image must be loaded with `kind load docker-image ... --name licht-dev`).
