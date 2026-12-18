// Graph index over a Topology: ids, status classification (via deriveProblems), broken order, blast radius.
import { deriveProblems, CRITICAL_POD_STATUSES, type Problem } from "@/lib/health";
import type { ResourceData, Node } from "@/types/kubernetes";
import { UNGROUPED, appId } from "./apps";
import type { Labels, Topology, TopoPod, TopoWorkload } from "./topology";

// ok < succeeded < unknown < warn < pending < failed (severity order, used for "worst of")
export type Status = "ok" | "succeeded" | "unknown" | "warn" | "pending" | "failed";
const RANK: Record<Status, number> = { ok: 0, succeeded: 1, unknown: 2, warn: 3, pending: 4, failed: 5 };
export const worst = (a: Status, b: Status): Status => (RANK[a] >= RANK[b] ? a : b);
export const isBroken = (s: Status) => RANK[s] >= RANK.warn;

export type Kind = "node" | "ns" | "app" | "Deployment" | "StatefulSet" | "DaemonSet" | "Job" | "CronJob" | "Pod" | "Service" | "PVC" | "PV" | string;

export interface Entity {
  id: string; kind: Kind; name: string; ns?: string; status: Status; reason?: string;
  pod?: TopoPod; workload?: TopoWorkload;
}

export const podId = (ns: string, name: string) => `pod/${ns}/${name}`;
export const wlId = (kind: string, ns: string, name: string) => `wl/${kind}/${ns}/${name}`;
export const svcId = (ns: string, name: string) => `svc/${ns}/${name}`;
export const pvcId = (ns: string, name: string) => `pvc/${ns}/${name}`;
export const pvId = (name: string) => `pv/${name}`;
export const nodeId = (name: string) => `node/${name}`;
export const nsId = (name: string) => `ns/${name}`;

export interface Graph {
  topo: Topology;
  entities: Map<string, Entity>;
  podWorkload: Map<string, string>; // pod id -> workload id
  workloadPods: Map<string, string[]>;
  nodePods: Map<string, string[]>; // node id -> pod ids ("node/" for unscheduled)
  nsWorkloads: Map<string, string[]>; // ns name -> workload ids
  appWorkloads: Map<string, string[]>; // app name (UNGROUPED when unlabelled) -> workload ids, across namespaces
  serviceWorkloads: Map<string, string[]>;
  workloadServices: Map<string, string[]>;
  // standalone pods share one pseudo-workload per namespace, so their service matches are kept per pod
  servicePods: Map<string, string[]>; // service id -> standalone pod ids it selects
  podServices: Map<string, string[]>; // standalone pod id -> service ids
  podPvcs: Map<string, string[]>;
  pvcPods: Map<string, string[]>;
  pvcPv: Map<string, string>;
  broken: string[]; // ids ordered by deriveProblems severity, then PVC/PV problems
}

const matches = (sel: Labels | undefined, labels: Labels | undefined) =>
  !!sel && Object.keys(sel).length > 0 && !!labels && Object.entries(sel).every(([k, v]) => labels[k] === v);

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };

// podStatusString matches what kubectl's STATUS column (and deriveProblems) expects.
export const podStatusString = (p: TopoPod) => (p.reason && CRITICAL_POD_STATUSES.has(p.reason) ? p.reason : p.phase);

// buildGraph indexes a Topology. `problems` lets a caller that holds the real ResourceData (the main app)
// pass deriveProblems(resourceData, nodes) directly so the map and HealthView agree item for item;
// without it (the /lab snapshot) problems are derived from a projection of the topology.
export function buildGraph(topo: Topology, problems?: Problem[]): Graph {
  const g: Graph = {
    topo, entities: new Map(), podWorkload: new Map(), workloadPods: new Map(), nodePods: new Map(), nsWorkloads: new Map(), appWorkloads: new Map(),
    serviceWorkloads: new Map(), workloadServices: new Map(), servicePods: new Map(), podServices: new Map(), podPvcs: new Map(), pvcPods: new Map(), pvcPv: new Map(), broken: [],
  };
  const E = g.entities;

  // deriveProblems is the single source of truth for "broken" (shared with HealthView).
  if (!problems) {
    const data = {
      pods: topo.pods.map((p) => ({ name: p.name, namespace: p.ns, status: podStatusString(p), ready: p.ready, restart: p.restarts })),
      deployments: topo.workloads.filter((w) => w.kind === "Deployment").map((w) => ({ name: w.name, namespace: w.ns, ready: `${w.ready}/${w.desired}` })),
      statefulSets: topo.workloads.filter((w) => w.kind === "StatefulSet").map((w) => ({ name: w.name, namespace: w.ns, ready: `${w.ready}/${w.desired}` })),
      daemonSets: topo.workloads.filter((w) => w.kind === "DaemonSet").map((w) => ({ name: w.name, namespace: w.ns, desired: String(w.desired), ready: String(w.ready) })),
    } as unknown as ResourceData;
    const nodes = topo.nodes.map((n) => ({ name: n.name, status: n.ready ? "Ready" : "NotReady" })) as Node[];
    problems = deriveProblems(data, nodes);
  }
  const sev = new Map<string, { s: Status; reason: string }>();
  for (const pr of problems) {
    const id = pr.kind === "Pod" ? podId(pr.namespace!, pr.name) : pr.kind === "Node" ? nodeId(pr.name) : wlId(pr.kind, pr.namespace!, pr.name);
    const s: Status = pr.sev === "critical" ? "failed" : pr.kind === "Pod" && pr.reason === "Pending" ? "pending" : "warn";
    if (!sev.has(id)) { sev.set(id, { s, reason: pr.reason }); g.broken.push(id); }
  }

  for (const n of topo.nodes) {
    const id = nodeId(n.name);
    E.set(id, { id, kind: "node", name: n.name, status: n.ready ? "ok" : "unknown", reason: n.ready ? undefined : "NotReady" });
  }
  for (const ns of topo.namespaces) E.set(nsId(ns), { id: nsId(ns), kind: "ns", name: ns, status: "ok" });
  for (const w of topo.workloads) {
    const id = wlId(w.kind, w.ns, w.name);
    E.set(id, { id, kind: w.kind, name: w.name, ns: w.ns, status: sev.get(id)?.s || "ok", reason: sev.get(id)?.reason, workload: w });
    push(g.nsWorkloads, w.ns, id);
  }
  for (const p of topo.pods) {
    const id = podId(p.ns, p.name);
    const st: Status = sev.get(id)?.s || (p.phase === "Succeeded" ? "succeeded" : p.phase === "Unknown" ? "unknown" : p.phase === "Pending" ? "pending" : "ok");
    E.set(id, { id, kind: "Pod", name: p.name, ns: p.ns, status: st, reason: sev.get(id)?.reason || podStatusString(p), pod: p });
    // Bare pods (or owners we did not list, e.g. static pods owned by a Node) get a pseudo-workload so every pod has a group.
    const kind = p.ownerKind && p.ownerKind !== "Node" ? p.ownerKind : "Pod";
    const wname = kind === "Pod" ? "(standalone)" : p.ownerName!;
    const wid = wlId(kind, p.ns, wname);
    if (!E.has(wid)) {
      const w: TopoWorkload = { kind, ns: p.ns, name: wname, desired: 0, ready: 0, labels: p.labels };
      E.set(wid, { id: wid, kind, name: wname, ns: p.ns, status: "ok", workload: w });
      push(g.nsWorkloads, p.ns, wid);
    }
    const we = E.get(wid)!;
    if (kind === "Pod") we.workload!.desired++;
    we.status = worst(we.status, st === "failed" ? "failed" : isBroken(st) ? "warn" : "ok");
    g.podWorkload.set(id, wid);
    push(g.workloadPods, wid, id);
    push(g.nodePods, nodeId(p.node || ""), id);
    for (const c of p.pvcs || []) { push(g.podPvcs, id, pvcId(p.ns, c)); push(g.pvcPods, pvcId(p.ns, c), id); }
    if (!g.nsWorkloads.has(p.ns) && !E.has(nsId(p.ns))) E.set(nsId(p.ns), { id: nsId(p.ns), kind: "ns", name: p.ns, status: "ok" });
  }

  // Apps: one pass over the workloads (pseudo-workloads for bare/unlisted owners have no object to label, so they stay ungrouped)
  for (const wids of g.nsWorkloads.values()) {
    for (const wid of wids) {
      const e = E.get(wid)!, app = e.workload?.app || UNGROUPED;
      push(g.appWorkloads, app, wid);
      const aid = appId(app), cur = E.get(aid);
      const st: Status = e.status === "pending" ? "warn" : e.status === "succeeded" || e.status === "unknown" ? "ok" : e.status;
      if (cur) cur.status = worst(cur.status, st); else E.set(aid, { id: aid, kind: "app", name: app, status: st });
    }
  }

  for (const s of topo.services) {
    const id = svcId(s.ns, s.name);
    let status: Status = "unknown"; // selector-less or matches nothing: no pods behind it
    for (const wid of g.nsWorkloads.get(s.ns) || []) {
      const w = E.get(wid)!.workload!;
      const pods = g.workloadPods.get(wid) || [];
      // standalone pods match on their own labels
      const selected = w.kind === "Pod" ? pods.filter((pid) => matches(s.selector, E.get(pid)!.pod!.labels)) : matches(s.selector, w.labels) ? pods : [];
      if (selected.length === 0) continue;
      push(g.serviceWorkloads, id, wid); push(g.workloadServices, wid, id);
      if (w.kind === "Pod") for (const pid of selected) { push(g.servicePods, id, pid); push(g.podServices, pid, id); }
      const ready = selected.filter((pid) => !isBroken(E.get(pid)!.status)).length;
      const st: Status = ready === 0 ? "failed" : ready < selected.length ? "warn" : "ok";
      status = status === "unknown" ? st : worst(status, st);
    }
    E.set(id, { id, kind: "Service", name: s.name, ns: s.ns, status, reason: status === "failed" ? "No ready endpoints" : status === "unknown" ? "No pods selected" : undefined });
  }
  for (const c of topo.pvcs) {
    const id = pvcId(c.ns, c.name);
    const status: Status = c.phase === "Bound" ? "ok" : c.phase === "Pending" ? "pending" : "failed";
    E.set(id, { id, kind: "PVC", name: c.name, ns: c.ns, status, reason: c.phase });
    if (c.volume) g.pvcPv.set(id, pvId(c.volume));
    if (status !== "ok") g.broken.push(id);
  }
  for (const v of topo.pvs) {
    const id = pvId(v.name);
    const status: Status = v.phase === "Bound" || v.phase === "Available" ? "ok" : v.phase === "Released" ? "warn" : "failed";
    E.set(id, { id, kind: "PV", name: v.name, status, reason: v.phase });
    if (status !== "ok") g.broken.push(id);
  }
  return g;
}

export interface Blast { root: string; affected: Set<string>; sentence: string }

// blastRadius: everything that depends on `id` (upstream: services, sibling pods) and what it depends on (PVC, PV, node).
export function blastRadius(g: Graph, id: string): Blast {
  const E = g.entities;
  const out = new Set<string>();
  const parts: string[] = [];
  const isStandalone = (wid: string) => E.get(wid)?.kind === "Pod";
  // pods behind a service: whole workloads, but only the matching pods of a standalone group
  const podsOf = (sid: string) => (g.serviceWorkloads.get(sid) || []).flatMap((w2) => (isStandalone(w2) ? (g.servicePods.get(sid) || []).filter((p) => g.podWorkload.get(p) === w2) : g.workloadPods.get(w2) || []));
  const addService = (sid: string) => { out.add(sid); for (const p of podsOf(sid)) out.add(p); };
  const addWorkload = (wid: string) => {
    out.add(wid);
    for (const sid of g.workloadServices.get(wid) || []) addService(sid);
  };
  // a standalone pod only reaches the services that select it, not every service of its namespace group
  const addOwner = (pid: string) => {
    const wid = g.podWorkload.get(pid)!;
    if (isStandalone(wid)) for (const sid of g.podServices.get(pid) || []) addService(sid);
    else addWorkload(wid);
  };
  const addPod = (pid: string) => {
    out.add(pid);
    for (const c of g.podPvcs.get(pid) || []) { out.add(c); const pv = g.pvcPv.get(c); if (pv) out.add(pv); }
    const node = E.get(pid)?.pod?.node;
    if (node) out.add(nodeId(node));
  };
  const e = E.get(id);
  if (!e) return { root: id, affected: out, sentence: "" };
  if (e.kind === "Pod") {
    addPod(id);
    addOwner(id);
  } else if (e.kind === "node") {
    // workloads with a pod here, and their pods on other nodes (where the remaining capacity is)
    for (const pid of g.nodePods.get(id) || []) {
      const wid = g.podWorkload.get(pid)!;
      out.add(pid); addOwner(pid);
      if (!isStandalone(wid)) for (const p of g.workloadPods.get(wid) || []) out.add(p);
    }
  } else if (e.kind === "Service") {
    for (const wid of g.serviceWorkloads.get(id) || []) out.add(wid);
    for (const p of podsOf(id)) out.add(p);
  } else if (e.kind === "PVC" || e.kind === "PV") {
    const pvc = e.kind === "PV" ? [...g.pvcPv].find(([, v]) => v === id)?.[0] : id;
    if (pvc) { out.add(pvc); const pv = g.pvcPv.get(pvc); if (pv) out.add(pv); for (const p of g.pvcPods.get(pvc) || []) { addPod(p); addOwner(p); } }
  } else if (g.workloadPods.has(id)) {
    addWorkload(id);
    for (const p of g.workloadPods.get(id)!) addPod(p);
  }
  out.delete(id);

  const count = (k: string) => [...out].filter((x) => E.get(x)?.kind === k);
  const svcs = count("Service");
  const wls = [...out].filter((x) => x.startsWith("wl/"));
  const pods = count("Pod");
  const vols = count("PVC");
  parts.push(`${e.kind === "node" ? "Node" : e.kind} ${e.name}${e.reason ? ` (${e.reason})` : ""}`);
  if (wls.length) parts.push(`${wls.length} workload${wls.length > 1 ? "s" : ""}`);
  if (svcs.length) parts.push(`${svcs.map((s) => `Service ${E.get(s)!.name}`).slice(0, 3).join(", ")}${svcs.length > 3 ? ` +${svcs.length - 3}` : ""}`);
  if (pods.length) parts.push(`${pods.length} pod${pods.length > 1 ? "s" : ""} (${pods.filter((p) => isBroken(E.get(p)!.status)).length} broken)`);
  if (vols.length) parts.push(vols.map((v) => `PVC ${E.get(v)!.name} ${E.get(v)!.reason}${g.pvcPv.get(v) ? ` -> PV ${E.get(g.pvcPv.get(v)!)?.name}` : ""}`).join(", "));
  return { root: id, affected: out, sentence: parts.join(" -> ") };
}
