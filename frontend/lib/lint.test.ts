import { describe, it, expect } from "vitest";
import { isUnpinned, lintCluster, podSpecFacts } from "./lint";
import type { ResourceData } from "@/types/kubernetes";

const empty = (): ResourceData => ({
  pods: [], services: [], deployments: [], replicaSets: [], statefulSets: [], daemonSets: [], jobs: [], cronJobs: [],
  persistentVolumeClaims: [], persistentVolumes: [], storageClasses: [], ingresses: [], horizontalPodAutoscalers: [],
  configMaps: [], secrets: [], serviceAccounts: [], roles: [], clusterRoles: [], roleBindings: [], clusterRoleBindings: [],
});

const good = {
  name: "app",
  image: "nginx:1.25",
  resources: { requests: { cpu: "10m" }, limits: { memory: "64Mi" } },
  readinessProbe: {},
  livenessProbe: {},
  securityContext: { runAsNonRoot: true },
};
const meta = { age: "", createdAt: null };
const dep = (name: string, lint: any, extra: any = {}) => ({ name, namespace: "shop", ready: "2/2", upToDate: "2", available: "2", ...meta, lint, replicas: 2, ...extra });

describe("isUnpinned", () => {
  it.each([
    ["nginx", true],
    ["nginx:latest", true],
    ["registry:5000/team/app", true],
    ["registry:5000/team/app:1.2", false],
    ["nginx:1.25", false],
    ["nginx@sha256:abc", false],
    ["nginx:latest@sha256:abc", false],
    ["localhost:5000/img@sha256:abc", false],
    ["localhost:5000/img:1.0", false],
    ["localhost:5000/img:latest", true],
    ["gcr.io/proj/img", true],
  ])("%s -> %s", (img, want) => expect(isUnpinned(img)).toBe(want));
});

describe("podSpecFacts", () => {
  it("applies image, security and root checks to initContainers but not probes/resources", () => {
    const f = podSpecFacts({
      initContainers: [{ name: "init", image: "busybox", securityContext: { privileged: true, runAsUser: 0 } }],
      containers: [good],
    })!;
    expect(f).toEqual({ latestImages: ["init: busybox"], privileged: ["init"], root: ["init"] });
  });
  it("lets a container-level runAsNonRoot override a pod-level runAsUser 0", () => {
    const f = podSpecFacts({ securityContext: { runAsUser: 0 }, containers: [{ ...good, securityContext: { runAsUser: 1000, runAsNonRoot: true } }] })!;
    expect(f.root).toBeUndefined();
  });
  it("returns nothing for a missing spec", () => expect(podSpecFacts(undefined)).toBeUndefined());
  it("is empty for a well-formed container", () => expect(podSpecFacts({ containers: [good] })).toEqual({}));
  it("flags missing resources, probes, tag and security", () => {
    const f = podSpecFacts({
      securityContext: { runAsUser: 0 },
      containers: [{ name: "a", image: "busybox" }, { name: "b", image: "x:1", securityContext: { privileged: true, runAsUser: 1000 } }],
      initContainers: [{ name: "init", image: "alpine:latest" }],
    })!;
    expect(f.noRequests).toEqual(["a", "b"]);
    expect(f.noLimits).toEqual(["a", "b"]);
    expect(f.noReadiness).toEqual(["a", "b"]);
    expect(f.noLiveness).toEqual(["a", "b"]);
    expect(f.latestImages).toEqual(["init: alpine:latest", "a: busybox"]);
    expect(f.privileged).toEqual(["b"]);
    // pod-level uid 0 applies to init + a; b overrides with 1000
    expect(f.root).toEqual(["init", "a"]);
  });
  it("treats runAsNonRoot=false as root", () => {
    expect(podSpecFacts({ containers: [{ ...good, securityContext: { runAsNonRoot: false } }] })!.root).toEqual(["app"]);
  });
});

describe("lintCluster", () => {
  it("scores 100 and scans nothing on empty data", () => {
    const r = lintCluster(empty());
    expect(r.scanned).toBe(0);
    expect(r.score).toBe(100);
  });

  it("counts findings per check and scores clean objects", () => {
    const d = empty();
    d.deployments = [dep("clean", podSpecFacts({ containers: [good] })), dep("bad", podSpecFacts({ containers: [{ name: "a", image: "x" }] }), { replicas: 1 })] as any;
    const r = lintCluster(d);
    const c = (id: string) => r.checks.find((x) => x.id === id)!.findings;
    expect(r.scanned).toBe(2);
    expect(r.flagged).toBe(1);
    expect(r.score).toBe(50);
    expect(c("noRequests").map((f) => f.name)).toEqual(["bad"]);
    expect(c("latest")[0].detail).toBe("a: x");
    expect(c("singleReplica").map((f) => f.name)).toEqual(["bad"]);
    expect(c("privileged")).toEqual([]);
  });

  it("filters by namespace", () => {
    const d = empty();
    d.deployments = [dep("a", { noLimits: ["c"] }), dep("b", { noLimits: ["c"] }, { namespace: "other" })] as any;
    expect(lintCluster(d, "other").checks.find((c) => c.id === "noLimits")!.findings.map((f) => f.name)).toEqual(["b"]);
  });

  it("ignores probes for batch workloads and Jobs owned by a CronJob, and skips objects without facts", () => {
    const d = empty();
    const f = { noReadiness: ["c"], noLiveness: ["c"] };
    d.jobs = [{ name: "j", namespace: "shop", completions: "", duration: "", ...meta, lint: f }, { name: "owned", namespace: "shop", completions: "", duration: "", ...meta, lint: f, ownerKind: "CronJob" }] as any;
    d.cronJobs = [{ name: "cj", namespace: "shop", schedule: "", suspend: false, active: 0, lastSchedule: "", ...meta, lint: f }] as any;
    d.deployments = [dep("nofacts", undefined)] as any;
    const r = lintCluster(d);
    expect(r.scanned).toBe(2);
    expect(r.flagged).toBe(0);
  });

  it("flags only bare pods (controller-owned pods carry no facts)", () => {
    const d = empty();
    d.pods = [
      { name: "bare", namespace: "shop", ready: "1/1", status: "Running", restart: 0, ...meta, ip: "", node: "", lint: { privileged: ["c"] } },
      { name: "owned", namespace: "shop", ready: "1/1", status: "Running", restart: 0, ...meta, ip: "", node: "", ownerKind: "ReplicaSet" },
    ] as any;
    const r = lintCluster(d);
    expect(r.scanned).toBe(1);
    expect(r.checks.find((c) => c.id === "privileged")!.findings[0]).toMatchObject({ kind: "Pod", name: "bare" });
  });

  it("flags services whose selector matches no template or pod labels", () => {
    const d = empty();
    d.deployments = [dep("web", {}, { templateLabels: { app: "web", tier: "fe" } })] as any;
    d.pods = [{ name: "p", namespace: "shop", ready: "", status: "", restart: 0, ...meta, ip: "", node: "", labels: { app: "bare" } }] as any;
    const svc = (name: string, selector: any, namespace = "shop") => ({ name, namespace, type: "", clusterIP: "", externalIPs: "", ports: "", age: "", selector });
    d.services = [svc("ok", { app: "web" }), svc("ok-bare", { app: "bare" }), svc("orphan", { app: "ghost" }), svc("partial", { app: "web", tier: "be" }), svc("none", undefined), svc("wrongns", { app: "web" }, "other")] as any;
    const r = lintCluster(d);
    expect(r.checks.find((c) => c.id === "noService")!.findings.map((f) => f.name)).toEqual(["orphan", "partial", "wrongns"]);
  });

  it("orders warnings before info", () => {
    const sev = lintCluster(empty()).checks.map((c) => c.severity);
    expect(sev).toEqual([...sev].sort((a, b) => (a === b ? 0 : a === "warn" ? -1 : 1)));
  });

  it("stays fast at 10k bare pods", () => {
    const d = empty();
    d.pods = Array.from({ length: 10000 }, (_, i) => ({ name: `p${i}`, namespace: `ns${i % 50}`, ready: "", status: "", restart: 0, ...meta, ip: "", node: "", labels: { a: String(i) }, lint: { noLimits: ["c"] } })) as any;
    d.services = Array.from({ length: 500 }, (_, i) => ({ name: `s${i}`, namespace: `ns${i % 50}`, type: "", clusterIP: "", externalIPs: "", ports: "", age: "", selector: { a: "nope" } })) as any;
    const t = performance.now();
    const r = lintCluster(d);
    expect(r.scanned).toBe(10500);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
