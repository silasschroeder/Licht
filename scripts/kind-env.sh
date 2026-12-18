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

scale() {
  # kwok talks to the current-context of the preset KUBECONFIG; refuse unless it is licht-dev.
  [ "$(kubectl config current-context)" = "$CTX" ] || { echo "current-context is not $CTX"; exit 1; }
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
  if ! pgrep -f "kwok --manage-all-nodes" >/dev/null; then
    nohup kwok --manage-all-nodes=false --config "$ROOT/deploy/kwok/stages.yaml" \
      --manage-nodes-with-annotation-selector=kwok.x-k8s.io/node=fake \
      > /tmp/licht-kwok.log 2>&1 &
  fi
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
  echo "Requested $NODES fake nodes, $((NS_COUNT * PODS_PER_NS)) fake pods (kwok log: /tmp/licht-kwok.log)"
}

unscale() {
  for n in $(seq 1 "$NS_COUNT"); do $K delete namespace "scale-$n" --ignore-not-found --wait=false; done
  $K delete nodes -l type=kwok --ignore-not-found
  pkill -f "kwok --manage-all-nodes" || true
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
