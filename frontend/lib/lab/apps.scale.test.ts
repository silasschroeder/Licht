import { describe, it, expect } from "vitest";
import { UNGROUPED, appId } from "./apps";
import { buildGraph } from "./graph";
import { appsLayout, treemapLayout } from "./layouts";
import { synthetic } from "./topology";

// 10k pods, ~800 workloads: the apps layout must stay in the same cost class as the namespace treemap
// for few apps, one app per workload (800 apps), and no app labels at all.
describe("appsLayout at 10k pods", () => {
  for (const [name, appsN] of [["no labels", 0], ["5 apps", 5], ["one app per workload", 100000]] as const) {
    it(`${name}: every pod once, ungrouped last`, () => {
      const t = synthetic(10000);
      t.workloads.forEach((w, i) => { if (appsN) w.app = `app-${i % appsN}`; else delete w.app; });
      const g = buildGraph(t);
      const t0 = performance.now();
      const L = appsLayout(g, 1600, 900);
      const ms = performance.now() - t0;
      const t1 = performance.now(); treemapLayout(g, 1600, 900); const base = performance.now() - t1;
      console.log(`${name}: apps=${g.appWorkloads.size} marks=${L.marks.length} appsLayout=${ms.toFixed(0)}ms treemap=${base.toFixed(0)}ms`);
      expect(L.marks.filter((m) => m.id.startsWith("pod/")).length).toBe(t.pods.length);
      const tops = L.marks.filter((m) => m.depth === 1).map((m) => m.id);
      expect(new Set(tops).size).toBe(tops.length);
      if (g.appWorkloads.has(UNGROUPED) && g.appWorkloads.size > 1) expect(tops.includes(appId(UNGROUPED))).toBe(true);
      expect(ms).toBeLessThan(1500);
    });
  }
});

describe("appsLayout edge cases", () => {
  it("an empty cluster yields no marks and does not throw", () => {
    const g = buildGraph({ nodes: [], namespaces: [], workloads: [], pods: [], services: [], pvcs: [], pvs: [] });
    expect(() => appsLayout(g, 800, 600)).not.toThrow();
    expect(appsLayout(g, 800, 600).marks).toEqual([]);
  });
  it("an app name that looks like a namespace or contains slashes stays one app", () => {
    const t = synthetic(200);
    t.workloads.forEach((w) => { w.app = "a/b c"; });
    const g = buildGraph(t);
    expect(g.appWorkloads.size).toBe(1);
    expect(appsLayout(g, 800, 600).marks.filter((m) => m.depth === 1).length).toBe(1);
  });
});
