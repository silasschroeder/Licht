// Shape of GET /api/topology (go/handlers/topology.go) plus a seeded synthetic generator.

export type Labels = Record<string, string>;

export interface TopoNode { name: string; ready: boolean; cpuMilli: number; memBytes: number; zone?: string }
export interface TopoWorkload { kind: string; ns: string; name: string; desired: number; ready: number; selector?: Labels; labels?: Labels; app?: string }
export interface TopoPod {
  ns: string; name: string; node?: string; phase: string; reason?: string; ready: string; restarts: number;
  ownerKind?: string; ownerName?: string; pvcs?: string[]; labels?: Labels;
}
export interface TopoService { ns: string; name: string; selector?: Labels }
export interface TopoPVC { ns: string; name: string; volume?: string; phase: string }
export interface TopoPV { name: string; phase: string; claim?: string }

export interface Topology {
  nodes: TopoNode[]; namespaces: string[]; workloads: TopoWorkload[]; pods: TopoPod[];
  services: TopoService[]; pvcs: TopoPVC[]; pvs: TopoPV[];
}

// mulberry32: tiny seeded PRNG so synthetic layouts are identical on every load.
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// synthetic builds the rubric dataset: 100 nodes, 40 namespaces, ~800 workloads, `podCount` pods,
// ~300 services, ~500 PVCs and exactly 5 injected faults (1 NotReady node, 1 CrashLoop deployment,
// 1 Pending PVC, 2 stray failed pods).
export function synthetic(podCount = 10000, seed = 42): Topology {
  const r = rng(seed);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const nodes: TopoNode[] = Array.from({ length: 100 }, (_, i) => ({
    name: `node-${String(i).padStart(3, "0")}`, ready: i !== 37, cpuMilli: 32000, memBytes: 256 * 2 ** 30, zone: `zone-${i % 3}`,
  }));
  const namespaces = Array.from({ length: 40 }, (_, i) => (i === 0 ? "shop" : i === 1 ? "data" : `team-${i}`));
  const kinds = ["Deployment", "Deployment", "Deployment", "Deployment", "StatefulSet", "DaemonSet", "Job"];
  const workloads: TopoWorkload[] = [];
  for (let i = 0; i < 800; i++) {
    const ns = namespaces[i % 40];
    const kind = i === 0 ? "Deployment" : i === 1 ? "StatefulSet" : pick(kinds);
    const name = i === 0 ? "cart" : i === 1 ? "db" : `${kind.toLowerCase().slice(0, 3)}-${i}`;
    workloads.push({ kind, ns, name, desired: 0, ready: 0, selector: { app: name }, labels: { app: name } });
  }
  // weights skew sizes so the treemap is not uniform
  const weights = workloads.map((_, i) => (i < 2 ? 3 : 0.2 + r() ** 3 * 4));
  const total = weights.reduce((a, b) => a + b, 0);
  const pods: TopoPod[] = [];
  workloads.forEach((w, wi) => {
    const n = Math.max(1, Math.round((weights[wi] / total) * podCount));
    for (let k = 0; k < n && pods.length < podCount; k++) {
      const node = nodes[Math.floor(r() * nodes.length)];
      const pod: TopoPod = {
        ns: w.ns, name: `${w.name}-${k}`, node: node.name, phase: "Running", ready: "1/1", restarts: 0,
        ownerKind: w.kind, ownerName: w.name,
      };
      if (wi === 0 && k < 3) Object.assign(pod, { reason: "CrashLoopBackOff", ready: "0/1", restarts: 7 });
      if (w.kind === "StatefulSet") pod.pvcs = [`data-${pod.name}`];
      if (w.kind === "Job") Object.assign(pod, { phase: "Succeeded", ready: "0/1" });
      pods.push(pod);
    }
  });
  // two stray failed pods
  for (const [at, reason] of [[0.4, "Error"], [0.8, "Evicted"]] as const) {
    const p = pods[Math.floor(pods.length * at)];
    if (p.ownerName !== "cart") Object.assign(p, { phase: "Failed", reason, ready: "0/1" });
  }
  for (const w of workloads) {
    const mine = pods.filter((p) => p.ownerName === w.name && p.ns === w.ns);
    w.desired = mine.length;
    w.ready = mine.filter((p) => p.ready === "1/1").length;
    if (w.kind === "Job") w.ready = w.desired;
  }
  const services: TopoService[] = workloads
    .filter((w, i) => w.kind !== "Job" && (i < 2 || r() < 0.45))
    .slice(0, 300)
    .map((w) => ({ ns: w.ns, name: w.name, selector: { app: w.name } }));
  const pvcs: TopoPVC[] = [];
  const pvs: TopoPV[] = [];
  for (const p of pods) for (const c of p.pvcs || []) {
    if (pvcs.length >= 500) { p.pvcs = undefined; break; }
    const pending = pvcs.length === 0;
    if (pending) Object.assign(p, { phase: "Pending", ready: "0/1", node: undefined });
    pvcs.push({ ns: p.ns, name: c, phase: pending ? "Pending" : "Bound", volume: pending ? undefined : `pv-${pvcs.length}` });
    if (!pending) pvs.push({ name: `pv-${pvcs.length - 1}`, phase: "Bound", claim: `${p.ns}/${c}` });
  }
  return { nodes, namespaces, workloads, pods, services, pvcs, pvs };
}

// loadTopology honours ?synthetic=N (perf/rubric runs) and otherwise reads the live cluster.
export async function loadTopology(search: string): Promise<Topology> {
  const n = new URLSearchParams(search).get("synthetic");
  if (n) return synthetic(parseInt(n, 10) || 10000);
  const res = await fetch("/api/topology");
  if (!res.ok) throw new Error(`GET /api/topology failed: ${res.status} ${await res.text()}`);
  return res.json();
}
