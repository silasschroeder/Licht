import { describe, it, expect } from "vitest";
import { buildGraph, blastRadius, podId, wlId, svcId, pvcId, nodeId } from "./graph";
import { synthetic, type Topology } from "./topology";

const topo: Topology = {
  nodes: [{ name: "n1", ready: true, cpuMilli: 1000, memBytes: 1 }, { name: "n2", ready: false, cpuMilli: 1000, memBytes: 1 }],
  namespaces: ["shop"],
  workloads: [{ kind: "Deployment", ns: "shop", name: "web", desired: 2, ready: 1, selector: { app: "web" }, labels: { app: "web" } }],
  pods: [
    { ns: "shop", name: "web-1", node: "n1", phase: "Pending", reason: "ImagePullBackOff", ready: "0/1", restarts: 0, ownerKind: "Deployment", ownerName: "web", pvcs: ["data"] },
    { ns: "shop", name: "web-2", node: "n2", phase: "Running", ready: "1/1", restarts: 0, ownerKind: "Deployment", ownerName: "web" },
    { ns: "shop", name: "loner", phase: "Pending", ready: "0/1", restarts: 0, labels: { app: "loner" } },
  ],
  services: [{ ns: "shop", name: "web", selector: { app: "web" } }, { ns: "shop", name: "headless" }],
  pvcs: [{ ns: "shop", name: "data", volume: "pv1", phase: "Bound" }],
  pvs: [{ name: "pv1", phase: "Bound", claim: "shop/data" }],
};

describe("buildGraph", () => {
  const g = buildGraph(topo);
  it("classifies with deriveProblems semantics", () => {
    expect(g.entities.get(podId("shop", "web-1"))!.status).toBe("failed");
    expect(g.entities.get(podId("shop", "web-2"))!.status).toBe("ok");
    expect(g.entities.get(podId("shop", "loner"))!.status).toBe("pending");
    expect(g.entities.get(wlId("Deployment", "shop", "web"))!.status).toBe("failed");
    expect(g.entities.get(nodeId("n2"))!.status).toBe("unknown");
    // critical first: the ImagePullBackOff pod and NotReady node before the pending pod
    expect(g.broken.indexOf(podId("shop", "web-1"))).toBeLessThan(g.broken.indexOf(podId("shop", "loner")));
    expect(g.broken).toContain(nodeId("n2"));
  });
  it("groups bare pods into a standalone pseudo-workload", () => {
    expect(g.podWorkload.get(podId("shop", "loner"))).toBe(wlId("Pod", "shop", "(standalone)"));
  });
  it("matches services by selector and marks selector-less ones", () => {
    expect(g.serviceWorkloads.get(svcId("shop", "web"))).toEqual([wlId("Deployment", "shop", "web")]);
    expect(g.entities.get(svcId("shop", "web"))!.status).toBe("warn");
    expect(g.entities.get(svcId("shop", "headless"))!.status).toBe("unknown");
  });
  it("computes blast radius for a broken pod", () => {
    const b = blastRadius(g, podId("shop", "web-1"));
    expect([...b.affected]).toEqual(expect.arrayContaining([svcId("shop", "web"), podId("shop", "web-2"), pvcId("shop", "data"), "pv/pv1", nodeId("n1")]));
    expect(b.sentence).toMatch(/Service web/);
  });
  it("computes blast radius for a NotReady node", () => {
    const b = blastRadius(g, nodeId("n2"));
    expect(b.affected.has(podId("shop", "web-1"))).toBe(true); // sibling on the healthy node
  });
});

describe("synthetic", () => {
  it("is deterministic and has the 5 rubric faults", () => {
    const t = synthetic(10000);
    expect(synthetic(10000).pods[1234]).toEqual(t.pods[1234]);
    expect(t.nodes).toHaveLength(100);
    expect(t.pods.length).toBeGreaterThan(9500);
    const g = buildGraph(t);
    const failedPods = [...g.entities.values()].filter((e) => e.kind === "Pod" && e.status === "failed");
    expect(failedPods.length).toBe(5); // 3 crashloop + 2 stray
    expect(t.nodes.filter((n) => !n.ready)).toHaveLength(1);
    expect(t.pvcs.filter((c) => c.phase === "Pending")).toHaveLength(1);
  });
});
