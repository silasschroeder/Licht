#!/usr/bin/env bash
# Create/reset the licht-dev kind cluster and seed it.
# Usage: scripts/kind-env.sh [up|reset|scale|unscale|down]
#   up      create cluster if missing + seed demo workloads (default)
#   reset   delete + recreate + seed
#   scale   add 100 kwok fake nodes + 10k fake pods (starts a local kwok process)
#   unscale remove the fake nodes/pods and stop kwok
# Uses the preset KUBECONFIG; always pins the kind-licht-dev context.
set -euo pipefail
CLUSTER=licht-dev
CTX=kind-$CLUSTER
ROOT=$(cd "$(dirname "$0")/.." && pwd)
K="kubectl --context $CTX"
NODES=${NODES:-100}; NS_COUNT=${NS_COUNT:-20}; PODS_PER_NS=${PODS_PER_NS:-500}

# Demo CRD + two custom resources, and one Helm release (idempotent).
seed_extras() {
  $K apply -f "$ROOT/deploy/demo/crd.yaml"
  $K wait --for=condition=established crd/widgets.demo.licht.dev --timeout=60s
  $K apply -f "$ROOT/deploy/demo/crd-instances.yaml"
  if command -v helm >/dev/null; then
    helm --kube-context kind-licht-dev upgrade --install demo-cache "$ROOT/deploy/demo/chart-demo" -n data
  else
    echo "helm not installed: skipping demo Helm release"
  fi
}

up() {
  kind get clusters | grep -qx "$CLUSTER" || kind create cluster --name "$CLUSTER" --wait 120s
  $K apply -f "$ROOT/deploy/demo/demo.yaml"
  seed_extras
  echo "Seeded demo workloads. Run backend locally: make run  ->  http://localhost:8080"
}

kwok_incluster() {
  docker image inspect registry.k8s.io/kwok/kwok:v0.8.0 >/dev/null 2>&1 || docker pull registry.k8s.io/kwok/kwok:v0.8.0 >/dev/null
  $K -n kube-system create configmap kwok-stages --from-file=stages.yaml="$ROOT/deploy/kwok/stages.yaml" \
    --dry-run=client -o yaml | $K apply -f - >/dev/null
  $K apply -f "$ROOT/deploy/kwok/in-cluster.yaml" >/dev/null
  $K -n kube-system rollout status deploy/kwok-controller --timeout=180s >/dev/null
}

scale() {
  # kwok runs in-cluster (deploy/kwok/in-cluster.yaml, kube-system/kwok-controller) so it does not
  # depend on the shell's kubeconfig current-context and survives agent/cycle restarts.
  kwok_incluster
  for i in $(seq -w 1 "$NODES"); do cat <<Y
apiVersion: v1
kind: Node
metadata:
  name: kwok-node-$i
  annotations: { kwok.x-k8s.io/node: fake }
  labels: { type: kwok, kubernetes.io/hostname: kwok-node-$i, topology.kubernetes.io/zone: zone-$((10#$i % 3)) }
spec:
  taints: [{ key: kwok.x-k8s.io/node, value: fake, effect: NoSchedule }]
status:
  allocatable: { cpu: "32", memory: 256Gi, pods: "200" }
  capacity: { cpu: "32", memory: 256Gi, pods: "200" }
---
Y
  done | $K apply -f - >/dev/null
  for n in $(seq 1 "$NS_COUNT"); do
    ns=scale-$n
    $K create namespace "$ns" --dry-run=client -o yaml | $K apply -f - >/dev/null
    cat <<Y | $K apply -f - >/dev/null
apiVersion: apps/v1
kind: Deployment
metadata: { name: fake-app, namespace: $ns, labels: { app.kubernetes.io/part-of: fleet-$((n % 4)) } }
spec:
  replicas: $PODS_PER_NS
  selector: { matchLabels: { app: fake-app } }
  template:
    metadata: { labels: { app: fake-app } }
    spec:
      nodeSelector: { type: kwok }
      tolerations: [{ key: kwok.x-k8s.io/node, operator: Exists, effect: NoSchedule }]
      containers: [{ name: app, image: fake-image }]
Y
  done
  echo "Requested $NODES fake nodes, $((NS_COUNT * PODS_PER_NS)) fake pods (kwok log: kubectl -n kube-system logs deploy/kwok-controller)"
}

unscale() {
  for n in $(seq 1 "$NS_COUNT"); do $K delete namespace "scale-$n" --ignore-not-found --wait=false; done
  $K delete nodes -l type=kwok --ignore-not-found
  $K delete -f "$ROOT/deploy/kwok/in-cluster.yaml" --ignore-not-found
  $K -n kube-system delete configmap kwok-stages --ignore-not-found
}

case "${1:-up}" in
  up) up ;;
  seed) seed_extras ;;
  reset) kind delete cluster --name "$CLUSTER"; up ;;
  scale) scale ;;
  unscale) unscale ;;
  down) unscale || true; kind delete cluster --name "$CLUSTER" ;;
  *) echo "unknown command $1"; exit 2 ;;
esac
