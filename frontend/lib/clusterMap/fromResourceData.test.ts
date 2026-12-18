import { describe, it, expect } from "vitest";
import { toTopology } from "./fromResourceData";
import { buildLiveGraph } from "@/hooks/useClusterGraph";
import { blastRadius, podId, wlId, svcId, pvcId, pvId } from "@/lib/lab/graph";
import { deriveProblems } from "@/lib/health";
import type { ResourceData, Node, Namespace } from "@/types/kubernetes";

const empty = (): ResourceData => ({
  pods: [], services: [], deployments: [], replicaSets: [], statefulSets: [], daemonSets: [], jobs: [], cronJobs: [],
  persistentVolumeClaims: [], persistentVolumes: [], ingresses: [], horizontalPodAutoscalers: [], configMaps: [], secrets: [],
  serviceAccounts: [], roles: [], clusterRoles: [], roleBindings: [], clusterRoleBindings: [],
});
const pod = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, namespace: "shop", ready: "1/1", status: "Running", restart: 0, age: "", ip: "", node: "n1", ...extra }) as any;

function fixture() {
  const d = empty();
  d.deployments = [{ name: "cart", namespace: "shop", ready: "1/2", upToDate: "2", available: "1", age: "", templateLabels: { app: "cart" } }];
  d.replicaSets = [{ name: "cart-7f9", namespace: "shop", desired: "2", current: "2", ready: "1", age: "", ownerKind: "Deployment", ownerName: "cart" }];
  d.statefulSets = [{ name: "db", namespace: "shop", ready: "1/1", age: "", templateLabels: { app: "db" } }];
  d.cronJobs = [{ name: "nightly", namespace: "shop", schedule: "0 0 * * *", suspend: false, active: 0, lastSchedule: "", age: "" }];
  d.jobs = [{ name: "nightly-1", namespace: "shop", completions: "1", duration: "", age: "", ownerKind: "CronJob", ownerName: "nightly" }];
  d.pods = [
    pod("cart-7f9-a", { ownerKind: "ReplicaSet", ownerName: "cart-7f9" }),
    pod("cart-7f9-b", { ownerKind: "ReplicaSet", ownerName: "cart-7f9", status: "Running", reason: "CrashLoopBackOff", ready: "0/1", restart: 7 }),
    pod("db-0", { ownerKind: "StatefulSet", ownerName: "db", pvcs: ["data-db-0"] }),
    pod("nightly-1-x", { ownerKind: "Job", ownerName: "nightly-1", status: "Succeeded", ready: "0/1" }),
    pod("debug", { labels: { app: "debug" } }),
  ];
  d.services = [{ name: "cart", namespace: "shop", type: "ClusterIP", clusterIP: "", externalIPs: "", ports: "", age: "", selector: { app: "cart" } }];
  d.persistentVolumeClaims = [{ name: "data-db-0", namespace: "shop", status: "Bound", volume: "pv-1", capacity: "", storageClass: "", age: "" }];
  d.persistentVolumes = [{ name: "pv-1", capacity: "", accessModes: "", status: "Bound", claim: "shop/data-db-0", storageClass: "", age: "" }];
  const nodes = [{ name: "n1", status: "Ready", roles: "", age: "", version: "" }] as Node[];
  const namespaces = [{ name: "shop", status: "Active", age: "" }, { name: "empty", status: "Active", age: "" }] as Namespace[];
  return { d, nodes, namespaces };
}

describe("toTopology (ResourceData -> cluster map topology)", () => {
  it("resolves owners to the top-level workload (RS -> Deployment, Job -> CronJob)", () => {
    const { d, nodes, namespaces } = fixture();
    const t = toTopology(d, nodes, namespaces);
    const owner = (n: string) => t.pods.find((p) => p.name === n)!;
    expect(owner("cart-7f9-a")).toMatchObject({ ownerKind: "Deployment", ownerName: "cart" });
    expect(owner("nightly-1-x")).toMatchObject({ ownerKind: "CronJob", ownerName: "nightly" });
    expect(owner("db-0")).toMatchObject({ ownerKind: "StatefulSet", ownerName: "db", pvcs: ["data-db-0"] });
    expect(owner("debug").ownerKind).toBeUndefined();
    // the CronJob-owned Job folds into the CronJob instead of being a second workload
    expect(t.workloads.map((w) => `${w.kind}/${w.name}`).sort()).toEqual(["CronJob/nightly", "Deployment/cart", "StatefulSet/db"]);
    expect(t.workloads.find((w) => w.name === "cart")).toMatchObject({ desired: 2, ready: 1, labels: { app: "cart" } });
    expect(t.namespaces).toEqual(["empty", "shop"]);
    expect(t.pvcs[0]).toEqual({ ns: "shop", name: "data-db-0", volume: "pv-1", phase: "Bound" });
  });

  it("marks exactly what deriveProblems marks as broken", () => {
    const { d, nodes, namespaces } = fixture();
    const g = buildLiveGraph(d, nodes, namespaces);
    const expected = deriveProblems(d, nodes).map((p) => (p.kind === "Pod" ? podId(p.namespace!, p.name) : wlId(p.kind, p.namespace!, p.name)));
    expect(g.broken).toEqual(expected);
    expect(g.broken).toContain(podId("shop", "cart-7f9-b"));
    expect(g.entities.get(podId("shop", "cart-7f9-b"))!.status).toBe("failed");
    expect(g.entities.get(podId("shop", "cart-7f9-a"))!.status).toBe("ok");
  });

  it("links service -> workload -> pod -> PVC -> PV for the impact path", () => {
    const { d, nodes, namespaces } = fixture();
    const g = buildLiveGraph(d, nodes, namespaces);
    expect(g.serviceWorkloads.get(svcId("shop", "cart"))).toEqual([wlId("Deployment", "shop", "cart")]);
    const b = blastRadius(g, podId("shop", "cart-7f9-b"));
    expect(b.affected.has(svcId("shop", "cart"))).toBe(true);
    expect(b.affected.has(podId("shop", "cart-7f9-a"))).toBe(true);
    const v = blastRadius(g, podId("shop", "db-0"));
    expect(v.affected.has(pvcId("shop", "data-db-0"))).toBe(true);
    expect(v.affected.has(pvId("pv-1"))).toBe(true);
  });

  it("updates live: a watch delta that fixes the pod clears it from broken", () => {
    const { d, nodes, namespaces } = fixture();
    d.pods[1] = { ...d.pods[1], reason: undefined, ready: "1/1", restart: 0 };
    d.deployments[0] = { ...d.deployments[0], ready: "2/2" };
    d.replicaSets[0] = { ...d.replicaSets[0], ready: "2" };
    expect(buildLiveGraph(d, nodes, namespaces).broken).toEqual([]);
  });

  it("REST-only rows (no StructureRefs yet) still map, as standalone pods", () => {
    const d = empty();
    d.pods = [pod("web-1")];
    const t = toTopology(d, [], []);
    expect(t.pods[0].ownerKind).toBeUndefined();
    expect(t.namespaces).toEqual(["shop"]);
  });
});
