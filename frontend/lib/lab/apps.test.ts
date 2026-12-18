import { describe, it, expect } from "vitest";
import { appOf, appId, UNGROUPED, PART_OF, INSTANCE, HELM_RELEASE } from "./apps";
import { buildGraph, podId, wlId } from "./graph";
import { appsLayout } from "./layouts";
import type { Topology, TopoWorkload } from "./topology";

describe("appOf (fallback order)", () => {
  it("prefers part-of, then instance, then the Helm release annotation", () => {
    const ann = { [HELM_RELEASE]: "rel" };
    expect(appOf({ [PART_OF]: "shop", [INSTANCE]: "inst" }, ann)).toBe("shop");
    expect(appOf({ [INSTANCE]: "inst" }, ann)).toBe("inst");
    expect(appOf({ app: "x" }, ann)).toBe("rel");
    expect(appOf({ [PART_OF]: "" , [INSTANCE]: "inst" }, ann)).toBe("inst");
  });
  it("is undefined when nothing marks the workload", () => {
    expect(appOf({ app: "x" }, {})).toBeUndefined();
    expect(appOf(undefined, undefined)).toBeUndefined();
    expect(appOf(null, null)).toBeUndefined();
  });
});

const wl = (kind: string, ns: string, name: string, app?: string): TopoWorkload => ({ kind, ns, name, desired: 1, ready: 1, app });
function topo(): Topology {
  const pod = (ns: string, name: string, owner: string, extra: object = {}) =>
    ({ ns, name, node: "n1", phase: "Running", ready: "1/1", restarts: 0, ownerKind: "Deployment", ownerName: owner, ...extra });
  return {
    nodes: [{ name: "n1", ready: true, cpuMilli: 0, memBytes: 0 }],
    namespaces: ["shop", "data", "misc"],
    workloads: [wl("Deployment", "shop", "web", "storefront"), wl("StatefulSet", "data", "db", "storefront"), wl("Deployment", "misc", "tool"), wl("Deployment", "misc", "blog", "blog")],
    pods: [
      pod("shop", "web-1", "web"), pod("shop", "web-2", "web", { reason: "CrashLoopBackOff", ready: "0/1", restarts: 5 }),
      pod("data", "db-0", "db", { ownerKind: "StatefulSet" }), pod("misc", "tool-1", "tool"), pod("misc", "blog-1", "blog"),
      pod("misc", "bare", "", { ownerKind: undefined, ownerName: undefined }),
    ],
    services: [], pvcs: [], pvs: [],
  };
}

describe("app grouping in the graph", () => {
  const g = buildGraph(topo());
  it("merges workloads of one app across namespaces", () => {
    expect([...g.appWorkloads.get("storefront")!].sort()).toEqual([wlId("Deployment", "shop", "web"), wlId("StatefulSet", "data", "db")].sort());
    expect(new Set(g.appWorkloads.get("storefront")!.map((w) => g.entities.get(w)!.ns))).toEqual(new Set(["shop", "data"]));
  });
  it("puts unlabelled workloads and bare pods in (ungrouped)", () => {
    expect(g.appWorkloads.get(UNGROUPED)).toContain(wlId("Deployment", "misc", "tool"));
    expect(g.appWorkloads.get(UNGROUPED)).toContain(wlId("Pod", "misc", "(standalone)"));
    expect(g.appWorkloads.has("blog")).toBe(true);
  });
  it("derives the app status from its workloads (a broken pod makes its app broken)", () => {
    expect(g.entities.get(appId("storefront"))!.status).not.toBe("ok");
    expect(g.entities.get(appId("blog"))!.status).toBe("ok");
    expect(g.entities.get(appId("storefront"))!.kind).toBe("app");
  });
});

describe("appsLayout", () => {
  const g = buildGraph(topo());
  const L = appsLayout(g, 1000, 600);
  it("nests app -> workload -> pod, with the namespace in the workload label", () => {
    const app = L.marks.find((m) => m.id === appId("storefront"))!;
    expect(app).toMatchObject({ kind: "app", depth: 1, container: true });
    const w = L.marks.find((m) => m.id === wlId("StatefulSet", "data", "db"))!;
    expect(w.parent).toBe(app.id);
    expect(w.label).toContain("data/db");
    expect(L.marks.find((m) => m.id === podId("data", "db-0"))!.parent).toBe(w.id);
  });
  it("lists the broken app first and (ungrouped) last, and every pod once", () => {
    const apps = L.marks.filter((m) => m.depth === 1).map((m) => m.id);
    expect(apps[0]).toBe(appId("storefront"));
    expect(apps[apps.length - 1]).toBe(appId(UNGROUPED));
    expect(L.marks.filter((m) => m.id.startsWith("pod/")).length).toBe(g.topo.pods.length);
  });
});
