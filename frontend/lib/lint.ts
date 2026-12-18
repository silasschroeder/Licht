import type { PodSpecFacts, ResourceData } from "@/types/kubernetes";

// Cluster lint: best-practice findings over the live ResourceData (popeye-style, read-only).
// Pod-spec facts are distilled once per watch event (podSpecFacts, in the data hook); this file only joins
// and counts, in a single pass per kind, so it stays linear at 10k pods.

export type LintSeverity = "warn" | "info";

export interface LintCheck {
  id: string;
  title: string;
  severity: LintSeverity;
  /** what is flagged and how to fix it, one sentence */
  hint: string;
}

export const LINT_CHECKS: LintCheck[] = [
  { id: "privileged", title: "Privileged containers", severity: "warn", hint: "securityContext.privileged is true. Drop it or grant only the capabilities needed." },
  { id: "root", title: "Containers running as root", severity: "warn", hint: "runAsUser is 0 or runAsNonRoot is false. Set runAsNonRoot: true with a non-zero user." },
  { id: "latest", title: "Images without a pinned tag", severity: "warn", hint: "The image uses :latest or has no tag. Pin a version or digest so rollouts are repeatable." },
  { id: "noRequests", title: "No resource requests", severity: "warn", hint: "The scheduler cannot place the container sensibly. Set cpu and memory requests." },
  { id: "noReadiness", title: "No readiness probe", severity: "warn", hint: "Traffic can reach the container before it is ready. Add a readinessProbe." },
  { id: "noService", title: "Services selecting nothing", severity: "warn", hint: "No workload or pod carries the labels in the Service selector, so it has no endpoints." },
  { id: "noLimits", title: "No resource limits", severity: "info", hint: "A runaway container can starve its neighbours. Set memory limits at least." },
  { id: "noLiveness", title: "No liveness probe", severity: "info", hint: "A hung container is never restarted. Add a livenessProbe." },
  { id: "singleReplica", title: "Single replica", severity: "info", hint: "One replica means downtime on every restart or node drain. Run two or more." },
];

export interface LintFinding {
  kind: string;
  namespace: string | null;
  name: string;
  /** which containers/images, or other specifics */
  detail: string;
}

export interface LintCheckResult extends LintCheck {
  findings: LintFinding[];
}

export interface LintReport {
  checks: LintCheckResult[];
  /** objects the lint looked at (workloads, bare pods, services) */
  scanned: number;
  /** scanned objects with at least one finding */
  flagged: number;
  /** percent of scanned objects with no findings (100 when nothing was scanned) */
  score: number;
}

const names = (xs: string[]) => xs.join(", ");

/** Distil the lint-relevant facts from a pod spec (template or pod). Returns undefined for a missing spec. */
export function podSpecFacts(spec: any): PodSpecFacts | undefined {
  if (!spec || typeof spec !== "object") return undefined;
  const f: PodSpecFacts = {};
  const push = (k: keyof PodSpecFacts, v: string) => ((f[k] ??= []).push(v));
  const podSc = spec.securityContext || {};
  const containers: any[] = spec.containers || [];
  for (const c of containers) {
    const n = c.name || "?";
    const r = c.resources || {};
    if (!r.requests || Object.keys(r.requests).length === 0) push("noRequests", n);
    if (!r.limits || Object.keys(r.limits).length === 0) push("noLimits", n);
    if (!c.readinessProbe) push("noReadiness", n);
    if (!c.livenessProbe) push("noLiveness", n);
  }
  for (const c of [...(spec.initContainers || []), ...containers]) {
    const n = c.name || "?";
    if (isUnpinned(c.image)) push("latestImages", `${n}: ${c.image || "(no image)"}`);
    const sc = c.securityContext || {};
    if (sc.privileged === true) push("privileged", n);
    const uid = sc.runAsUser ?? podSc.runAsUser;
    const nonRoot = sc.runAsNonRoot ?? podSc.runAsNonRoot;
    if (uid === 0 || nonRoot === false) push("root", n);
  }
  return f;
}

/** True for an image reference with no tag, or the :latest tag. A digest pin is fine. */
export function isUnpinned(image: string | undefined): boolean {
  if (!image) return false;
  if (image.includes("@")) return false;
  const last = image.slice(image.lastIndexOf("/") + 1);
  const i = last.indexOf(":");
  if (i === -1) return true;
  return last.slice(i + 1) === "latest";
}

const inNs = (ns: string | undefined | null, want: string) => !want || ns === want;

/** Does every selector entry appear in labels? An empty selector never matches (it selects nothing for a Service). */
function selects(selector: Record<string, string>, labels: Record<string, string> | undefined): boolean {
  if (!labels) return false;
  for (const k in selector) if (labels[k] !== selector[k]) return false;
  return true;
}

/**
 * Run every check. `namespace` ("" for all) filters what is scanned. Objects whose spec facts have not arrived
 * yet (REST summaries before the watch SYNC) are not scanned, so the score never counts what it cannot see.
 */
export function lintCluster(data: ResourceData, namespace = ""): LintReport {
  const by: Record<string, LintFinding[]> = Object.fromEntries(LINT_CHECKS.map((c) => [c.id, []]));
  let scanned = 0;
  let flagged = 0;

  const scanSpec = (kind: string, o: { name: string; namespace?: string | null; lint?: PodSpecFacts; replicas?: number }, opts: { probes: boolean; replicas?: boolean }) => {
    const f = o.lint;
    if (!f) return;
    scanned++;
    let hit = false;
    const add = (id: string, detail: string) => {
      by[id].push({ kind, namespace: o.namespace ?? null, name: o.name, detail });
      hit = true;
    };
    if (f.privileged) add("privileged", names(f.privileged));
    if (f.root) add("root", names(f.root));
    if (f.latestImages) add("latest", names(f.latestImages));
    if (f.noRequests) add("noRequests", names(f.noRequests));
    if (f.noLimits) add("noLimits", names(f.noLimits));
    if (opts.probes && f.noReadiness) add("noReadiness", names(f.noReadiness));
    if (opts.probes && f.noLiveness) add("noLiveness", names(f.noLiveness));
    if (opts.replicas && o.replicas === 1) add("singleReplica", "1 replica");
    if (hit) flagged++;
  };

  for (const d of data.deployments || []) if (inNs(d.namespace, namespace)) scanSpec("Deployment", d, { probes: true, replicas: true });
  for (const s of data.statefulSets || []) if (inNs(s.namespace, namespace)) scanSpec("StatefulSet", s, { probes: true, replicas: true });
  for (const d of data.daemonSets || []) if (inNs(d.namespace, namespace)) scanSpec("DaemonSet", d, { probes: true });
  // batch workloads run to completion, so probes do not apply; Jobs spawned by a CronJob are covered by it
  for (const c of data.cronJobs || []) if (inNs(c.namespace, namespace)) scanSpec("CronJob", c, { probes: false });
  for (const j of data.jobs || []) if (inNs(j.namespace, namespace) && j.ownerKind !== "CronJob") scanSpec("Job", j, { probes: false });
  // pods with a listed controller are covered by that workload; the rest carry their own facts
  for (const p of data.pods || []) if (inNs(p.namespace, namespace) && p.lint) scanSpec("Pod", p, { probes: true });

  // Services: index selectable label sets per namespace once (template labels + bare pod labels), then test each service
  const labelSets = new Map<string, Record<string, string>[]>();
  const addLabels = (ns: string, l: Record<string, string> | undefined) => {
    if (!l) return;
    const arr = labelSets.get(ns);
    if (arr) arr.push(l);
    else labelSets.set(ns, [l]);
  };
  for (const kind of ["deployments", "replicaSets", "statefulSets", "daemonSets", "jobs"] as const)
    for (const w of data[kind] || []) addLabels(w.namespace, w.templateLabels);
  for (const p of data.pods || []) addLabels(p.namespace, p.labels);
  const workloadsLoaded = (data.deployments?.length || 0) + (data.pods?.length || 0) + (data.statefulSets?.length || 0) + (data.daemonSets?.length || 0) > 0;
  for (const s of data.services || []) {
    if (!inNs(s.namespace, namespace)) continue;
    const sel = s.selector;
    // no selector = ExternalName or hand-managed Endpoints: nothing to check. Without the watch SYNC the selector is absent too.
    if (!sel || Object.keys(sel).length === 0 || !workloadsLoaded) continue;
    scanned++;
    const sets = labelSets.get(s.namespace) || [];
    if (!sets.some((l) => selects(sel, l))) {
      by.noService.push({ kind: "Service", namespace: s.namespace, name: s.name, detail: Object.entries(sel).map(([k, v]) => `${k}=${v}`).join(", ") });
      flagged++;
    }
  }

  const rank = (c: LintCheck) => (c.severity === "warn" ? 0 : 1);
  const checks = LINT_CHECKS.map((c) => ({ ...c, findings: by[c.id] })).sort((a, b) => rank(a) - rank(b));
  return { checks, scanned, flagged, score: scanned === 0 ? 100 : Math.round(((scanned - flagged) / scanned) * 100) };
}
