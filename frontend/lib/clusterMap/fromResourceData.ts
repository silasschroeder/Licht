// Adapter: the main app's live ResourceData (REST + /api/watch/stream) -> the lab Topology shape,
// so the cluster map reuses lib/lab/graph.ts + layouts.ts and updates with every watch delta.
// Structural edges (owners, selectors, template labels, PVC mounts) come from StructureRefs, which the
// watch stream fills from full objects; REST-only rows simply have no edges until the SYNC lands.
import type { Namespace, Node, ResourceData } from "@/types/kubernetes";
import type { Topology, TopoPod, TopoWorkload } from "@/lib/lab/topology";

const ratio = (s: string | undefined): [number, number] => {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec((s || "").trim());
  return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [0, 0];
};
const num = (s: string | number | undefined) => {
  const n = typeof s === "number" ? s : parseInt(s || "0", 10);
  return Number.isFinite(n) ? n : 0;
};

export function toTopology(data: ResourceData, nodes: Node[], namespaces: Namespace[]): Topology {
  // intermediate controllers -> their top-level owner (ReplicaSet -> Deployment, Job -> CronJob)
  const up = new Map<string, { kind: string; name: string }>();
  for (const rs of data.replicaSets || [])
    if (rs.ownerKind === "Deployment" && rs.ownerName) up.set(`ReplicaSet/${rs.namespace}/${rs.name}`, { kind: "Deployment", name: rs.ownerName });
  for (const j of data.jobs || [])
    if (j.ownerKind === "CronJob" && j.ownerName) up.set(`Job/${j.namespace}/${j.name}`, { kind: "CronJob", name: j.ownerName });

  const workloads: TopoWorkload[] = [];
  for (const d of data.deployments || []) {
    const [ready, desired] = ratio(d.ready);
    workloads.push({ kind: "Deployment", ns: d.namespace, name: d.name, desired, ready, labels: d.templateLabels, app: d.app });
  }
  for (const s of data.statefulSets || []) {
    const [ready, desired] = ratio(s.ready);
    workloads.push({ kind: "StatefulSet", ns: s.namespace, name: s.name, desired, ready, labels: s.templateLabels, app: s.app });
  }
  for (const d of data.daemonSets || [])
    workloads.push({ kind: "DaemonSet", ns: d.namespace, name: d.name, desired: num(d.desired), ready: num(d.ready), labels: d.templateLabels, app: d.app });
  // a ReplicaSet without a Deployment (created directly, or by a controller we do not list) is its own workload
  for (const rs of data.replicaSets || [])
    if (!up.has(`ReplicaSet/${rs.namespace}/${rs.name}`)) workloads.push({ kind: "ReplicaSet", ns: rs.namespace, name: rs.name, desired: num(rs.desired), ready: num(rs.ready), labels: rs.templateLabels, app: rs.app });
  for (const c of data.cronJobs || []) workloads.push({ kind: "CronJob", ns: c.namespace, name: c.name, desired: 0, ready: 0, app: c.app });
  // Jobs owned by a CronJob fold into it; standalone Jobs are their own workload.
  for (const j of data.jobs || [])
    if (!up.has(`Job/${j.namespace}/${j.name}`)) workloads.push({ kind: "Job", ns: j.namespace, name: j.name, desired: 0, ready: 0, labels: j.templateLabels, app: j.app });

  const pods: TopoPod[] = (data.pods || []).map((p) => {
    let ownerKind = p.ownerKind, ownerName = p.ownerName;
    const top = ownerKind ? up.get(`${ownerKind}/${p.namespace}/${ownerName}`) : undefined;
    if (top) { ownerKind = top.kind; ownerName = top.name; }
    return {
      ns: p.namespace, name: p.name, node: p.node || undefined, phase: p.status, reason: p.reason,
      ready: p.ready, restarts: p.restart || 0, ownerKind, ownerName, pvcs: p.pvcs, labels: p.labels,
    };
  });

  const nsNames = new Set((namespaces || []).map((n) => n.name));
  for (const p of pods) nsNames.add(p.ns);

  return {
    nodes: (nodes || []).map((n) => ({ name: n.name, ready: n.status !== "NotReady" && n.status !== "Unknown", cpuMilli: 0, memBytes: 0 })),
    namespaces: [...nsNames].sort(),
    workloads,
    pods,
    services: (data.services || []).map((s) => ({ ns: s.namespace, name: s.name, selector: s.selector })),
    pvcs: (data.persistentVolumeClaims || []).map((c) => ({ ns: c.namespace, name: c.name, volume: c.volume || undefined, phase: c.status })),
    pvs: (data.persistentVolumes || []).map((v) => ({ name: v.name, phase: v.status, claim: v.claim || undefined })),
  };
}
