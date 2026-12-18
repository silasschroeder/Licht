"use client";

import { useState, useEffect, useRef } from "react";
import { ResourceData, Pod, Node, Namespace } from "@/types/kubernetes";
import { loadInitial } from "@/lib/initialLoad";
import { appOf } from "@/lib/lab/apps";
import { podSpecFacts } from "@/lib/lint";

const API_BASE = "";

const RECENT_CAP = 20;

// Structural refs from full watch objects (see StructureRefs in types/kubernetes.ts).
const controllerOf = (o: any): { ownerKind?: string; ownerName?: string } => {
  const ref = (o?.metadata?.ownerReferences || []).find((r: any) => r.controller);
  return ref ? { ownerKind: ref.kind, ownerName: ref.name } : {};
};
const LISTED_CONTROLLERS = new Set(["ReplicaSet", "StatefulSet", "DaemonSet", "Job"]);
const nonEmpty = (m: any) => (m && Object.keys(m).length ? (m as Record<string, string>) : undefined);

// podReason mirrors kubectl's STATUS column (and go/handlers/topology.go podReason): a failing init container
// wins, then any waiting container, then a terminated one that did not just complete (a finished sidecar must
// not mask a crashing app container). The reason is kept raw (CrashLoopBackOff, not Init:CrashLoopBackOff)
// so deriveProblems' CRITICAL_POD_STATUSES matches it.
export const podReason = (o: any): string | undefined => {
  for (const cs of o.status?.initContainerStatuses || []) {
    const t = cs.state?.terminated, w = cs.state?.waiting;
    if (t && t.exitCode !== 0) return t.reason || "Error";
    if (w?.reason && w.reason !== "PodInitializing") return w.reason;
  }
  const cs = o.status?.containerStatuses || [];
  for (const c of cs) if (c.state?.waiting?.reason) return c.state.waiting.reason;
  if (o.status?.phase !== "Succeeded")
    for (const c of cs) {
      const t = c.state?.terminated;
      if (t?.reason && t.reason !== "Completed") return t.reason;
    }
  return o.status?.reason || undefined;
};

export interface ActivityEntry {
  kind: string;
  type: string;
  name: string;
  namespace: string | null;
  ts: number;
}

interface UseKubernetesDataReturn {
  resourceData: ResourceData;
  nodes: Node[];
  namespaces: Namespace[];
  loading: boolean;
  error: string | null;
  lastUpdated: Date | null;
  connectionState: "connecting" | "live" | "reconnecting";
  counts: Record<string, number>;
  recent: ActivityEntry[];
  /** optional kinds (RBAC) the caller may not list: key -> HTTP status */
  unavailable: Record<string, number>;
  fetchData: () => Promise<void>;
}

export function useKubernetesData(): UseKubernetesDataReturn {
  const [resourceData, setResourceData] = useState<ResourceData>({
    pods: [],
    services: [],
    deployments: [],
    replicaSets: [],
    statefulSets: [],
    daemonSets: [],
    jobs: [],
    cronJobs: [],
    persistentVolumeClaims: [],
    persistentVolumes: [],
    storageClasses: [],
    ingresses: [],
    horizontalPodAutoscalers: [],
    configMaps: [],
    secrets: [],
    serviceAccounts: [],
    roles: [],
    clusterRoles: [],
    roleBindings: [],
    clusterRoleBindings: [],
  });
  const [nodes, setNodes] = useState<Node[]>([]);
  const [namespaces, setNamespaces] = useState<Namespace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [connectionState, setConnectionState] =
    useState<"connecting" | "live" | "reconnecting">("connecting");
  const [recent, setRecent] = useState<ActivityEntry[]>([]);
  const [unavailable, setUnavailable] = useState<Record<string, number>>({});

  const ssePodsActiveRef = useRef(false);

  // Helper functions for SSE updates
  const upsert = <T,>(arr: T[], isSame: (item: T) => boolean, item: T): T[] => {
    const i = arr.findIndex(isSame);
    if (i === -1) arr.push(item);
    else arr[i] = item;
    return arr;
  };

  const rm = <T,>(arr: T[], isSame: (item: T) => boolean): T[] => {
    const i = arr.findIndex(isSame);
    if (i !== -1) arr.splice(i, 1);
    return arr;
  };

  // Fetch initial data
  const fetchData = async () => {
    try {
      setLoading(true);
      setError(null);

      const endpoints = {
        pods: "/api/pods",
        services: "/api/services",
        deployments: "/api/deployments",
        replicaSets: "/api/replicasets",
        statefulSets: "/api/statefulsets",
        daemonSets: "/api/daemonsets",
        jobs: "/api/jobs",
        cronJobs: "/api/cronjobs",
        persistentVolumeClaims: "/api/persistentvolumeclaims",
        persistentVolumes: "/api/persistentvolumes",
        storageClasses: "/api/storageclasses",
        ingresses: "/api/ingresses",
        horizontalPodAutoscalers: "/api/horizontalpodautoscalers",
        configMaps: "/api/configmaps",
        secrets: "/api/secrets",
        serviceAccounts: "/api/serviceaccounts",
        roles: "/api/roles",
        clusterRoles: "/api/clusterroles",
        roleBindings: "/api/rolebindings",
        clusterRoleBindings: "/api/clusterrolebindings",
        nodes: "/api/nodes",
        namespaces: "/api/namespaces",
      };

      const { data: dataMap, unavailable: missing } = await loadInitial(
        endpoints,
        fetch,
        API_BASE
      );
      setUnavailable(missing);

      setNodes(dataMap.nodes || []);
      setNamespaces(dataMap.namespaces || []);

      const withCreatedAt = (arr: any[]) =>
        Array.isArray(arr)
          ? arr.map((o) => ({
              ...o,
              createdAt:
                o.createdAt ??
                o?.metadata?.creationTimestamp ??
                o?.status?.startTime ??
                null,
            }))
          : [];

      setResourceData((prev) => ({
        ...prev,
        pods: ssePodsActiveRef.current
          ? prev.pods
          : withCreatedAt(dataMap.pods || []),
        services: withCreatedAt(dataMap.services || []),
        deployments: withCreatedAt(dataMap.deployments || []),
        replicaSets: withCreatedAt(dataMap.replicaSets || []),
        statefulSets: withCreatedAt(dataMap.statefulSets || []),
        daemonSets: withCreatedAt(dataMap.daemonSets || []),
        jobs: withCreatedAt(dataMap.jobs || []),
        cronJobs: withCreatedAt(dataMap.cronJobs || []),
        persistentVolumeClaims: withCreatedAt(dataMap.persistentVolumeClaims || []),
        persistentVolumes: withCreatedAt(dataMap.persistentVolumes || []),
        storageClasses: withCreatedAt(dataMap.storageClasses || []),
        ingresses: withCreatedAt(dataMap.ingresses || []),
        horizontalPodAutoscalers: withCreatedAt(dataMap.horizontalPodAutoscalers || []),
        configMaps: withCreatedAt(dataMap.configMaps || []),
        secrets: withCreatedAt(dataMap.secrets || []),
        serviceAccounts: withCreatedAt(dataMap.serviceAccounts || []),
        roles: withCreatedAt(dataMap.roles || []),
        clusterRoles: withCreatedAt(dataMap.clusterRoles || []),
        roleBindings: withCreatedAt(dataMap.roleBindings || []),
        clusterRoleBindings: withCreatedAt(dataMap.clusterRoleBindings || []),
      }));

      console.log("Successfully loaded", (dataMap.pods || []).length, "pods");
      console.log("Successfully loaded", (dataMap.nodes || []).length, "nodes");
      console.log(
        "Successfully loaded",
        (dataMap.namespaces || []).length,
        "namespaces"
      );

      setLastUpdated(new Date());
    } catch (e: any) {
      console.error(e);
      setError(e.message || "Load failed");
    } finally {
      setLoading(false);
    }
  };

  // Initial data load
  useEffect(() => {
    fetchData();
  }, []);

  // SSE connection for live updates
  useEffect(() => {

    const es = new EventSource(`${API_BASE}/api/watch/stream`, {
      withCredentials: true,
    });

    es.onopen = () => setConnectionState("live");
    es.onerror = () => setConnectionState("reconnecting");

    const handle = (ev: MessageEvent) => {
      let msg: any;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      const kind = msg.kind;
      const t = msg.type;
      const o = msg.object || {};
      const createdAt =
        o?.metadata?.creationTimestamp || o?.metadata?.creation_time || null;

      // Capture change events (not the initial SYNC burst) for the activity feed.
      if (t === "ADDED" || t === "MODIFIED" || t === "DELETED") {
        setRecent((prev) => {
          const entry: ActivityEntry = {
            kind,
            type: t,
            name: o?.metadata?.name || "",
            namespace: o?.metadata?.namespace ?? null,
            ts: Date.now(),
          };
          const next = [entry, ...prev];
          return next.length > RECENT_CAP ? next.slice(0, RECENT_CAP) : next;
        });
      }

      if (kind === "Pod") {
        ssePodsActiveRef.current = true;
        const total =
          (o.spec?.containers?.length || 0) +
          (o.spec?.initContainers?.length || 0);
        const ready =
          (o.status?.containerStatuses || []).reduce(
            (n: number, cs: any) => n + (cs.ready ? 1 : 0),
            0
          ) +
          (o.status?.initContainerStatuses || []).reduce(
            (n: number, cs: any) => n + (cs.ready ? 1 : 0),
            0
          );
        const item: Pod = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          ready: `${ready}/${total}`,
          status: o.status?.phase || "Unknown",
          restart: (o.status?.containerStatuses || []).reduce(
            (n: number, cs: any) => n + (cs.restartCount || 0),
            0
          ),
          age: "",
          ip: o.status?.podIP || "",
          node: o.spec?.nodeName || "",
          createdAt,
        };
        const owner = controllerOf(o);
        if (owner.ownerKind) Object.assign(item, owner);
        // owned pods match services via their workload's template labels; pods without a listed controller
        // (bare, static/Node-owned, custom controllers) keep their own labels for that
        if (!owner.ownerKind || !LISTED_CONTROLLERS.has(owner.ownerKind)) {
          item.labels = nonEmpty(o.metadata?.labels);
          // covered by a listed workload otherwise; only pods without one carry their own lint facts
          item.lint = podSpecFacts(o.spec);
        }
        const pvcs = (o.spec?.volumes || [])
          .map((v: any) => v.persistentVolumeClaim?.claimName)
          .filter(Boolean);
        if (pvcs.length) item.pvcs = pvcs;
        const reason = podReason(o);
        if (reason && reason !== item.status) item.reason = reason;
        setResourceData((prev) => {
          const pods = [...(prev.pods || [])];
          const same = (x: Pod) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(pods, same);
          else upsert(pods, same, item);
          return { ...prev, pods };
        });
        return;
      }

      if (kind === "Service") {
        const ports = (o.spec?.ports || [])
          .map(
            (p: any) =>
              `${p.port}${p.nodePort ? `:${p.nodePort}` : ""}/${
                p.protocol || "TCP"
              }`
          )
          .join(", ");
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          type: o.spec?.type || "",
          clusterIP: o.spec?.clusterIP || "",
          externalIPs: (o.spec?.externalIPs || []).join(", "),
          ports,
          age: "",
          createdAt,
          selector: nonEmpty(o.spec?.selector),
        };
        setResourceData((prev) => {
          const services = [...(prev.services || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(services, same);
          else upsert(services, same, item);
          return { ...prev, services };
        });
        return;
      }

      if (kind === "Deployment") {
        const specRep = o.spec?.replicas ?? 0;
        const ready = o.status?.readyReplicas ?? 0;
        const updated = o.status?.updatedReplicas ?? 0;
        const available = o.status?.availableReplicas ?? 0;
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          ready: `${ready}/${specRep}`,
          upToDate: `${updated}`,
          available: `${available}`,
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          templateLabels: nonEmpty(o.spec?.template?.metadata?.labels),
          lint: podSpecFacts(o.spec?.template?.spec),
          replicas: o.spec?.replicas ?? 1,
        };
        setResourceData((prev) => {
          const deployments = [...(prev.deployments || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(deployments, same);
          else upsert(deployments, same, item);
          return { ...prev, deployments };
        });
        return;
      }

      if (kind === "ReplicaSet") {
        const desired = o.spec?.replicas ?? 0;
        const current = o.status?.replicas ?? 0;
        const ready = o.status?.readyReplicas ?? 0;
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          desired: `${desired}`,
          current: `${current}`,
          ready: `${ready}`,
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          ...controllerOf(o),
          templateLabels: nonEmpty(o.spec?.template?.metadata?.labels),
        };
        setResourceData((prev) => {
          const replicaSets = [...(prev.replicaSets || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(replicaSets, same);
          else upsert(replicaSets, same, item);
          return { ...prev, replicaSets };
        });
        return;
      }

      if (kind === "StatefulSet") {
        const specRep = o.spec?.replicas ?? 0;
        const ready = o.status?.readyReplicas ?? 0;
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          ready: `${ready}/${specRep}`,
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          templateLabels: nonEmpty(o.spec?.template?.metadata?.labels),
          lint: podSpecFacts(o.spec?.template?.spec),
          replicas: o.spec?.replicas ?? 1,
        };
        setResourceData((prev) => {
          const statefulSets = [...(prev.statefulSets || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(statefulSets, same);
          else upsert(statefulSets, same, item);
          return { ...prev, statefulSets };
        });
        return;
      }

      if (kind === "DaemonSet") {
        const desired = o.status?.desiredNumberScheduled ?? 0;
        const current = o.status?.currentNumberScheduled ?? 0;
        const ready = o.status?.numberReady ?? 0;
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          desired: `${desired}`,
          current: `${current}`,
          ready: `${ready}`,
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          templateLabels: nonEmpty(o.spec?.template?.metadata?.labels),
          lint: podSpecFacts(o.spec?.template?.spec),
        };
        setResourceData((prev) => {
          const daemonSets = [...(prev.daemonSets || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(daemonSets, same);
          else upsert(daemonSets, same, item);
          return { ...prev, daemonSets };
        });
        return;
      }

      if (kind === "Job") {
        const completions =
          (o.status?.succeeded ?? 0) + (o.status?.failed ?? 0);
        const duration = "";
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          completions: `${completions}`,
          duration,
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          ...controllerOf(o),
          templateLabels: nonEmpty(o.spec?.template?.metadata?.labels),
          lint: podSpecFacts(o.spec?.template?.spec),
        };
        setResourceData((prev) => {
          const jobs = [...(prev.jobs || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(jobs, same);
          else upsert(jobs, same, item);
          return { ...prev, jobs };
        });
        return;
      }

      if (kind === "CronJob") {
        const item = {
          name: o.metadata?.name || "",
          namespace: o.metadata?.namespace || "",
          schedule: o.spec?.schedule || "",
          suspend: !!o.spec?.suspend,
          active: (o.status?.active || []).length || 0,
          lastSchedule: o.status?.lastScheduleTime || "",
          age: "",
          app: appOf(o.metadata?.labels, o.metadata?.annotations),
          createdAt,
          lint: podSpecFacts(o.spec?.jobTemplate?.spec?.template?.spec),
        };
        setResourceData((prev) => {
          const cronJobs = [...(prev.cronJobs || [])];
          const same = (x: any) =>
            x.namespace === item.namespace && x.name === item.name;
          if (t === "DELETED") rm(cronJobs, same);
          else upsert(cronJobs, same, item);
          return { ...prev, cronJobs };
        });
        return;
      }

      if (kind === "Node") {
        const ready = (o.status?.conditions || []).find((c: any) => c.type === "Ready");
        const labels: Record<string, string> = o.metadata?.labels || {};
        const roles = Object.keys(labels)
          .filter((k) => k.startsWith("node-role.kubernetes.io/"))
          .map((k) => k.slice("node-role.kubernetes.io/".length))
          .join(",");
        const item: Node = {
          name: o.metadata?.name || "",
          age: "",
          createdAt,
          status: ready ? (ready.status === "True" ? "Ready" : "NotReady") : "Unknown",
          unschedulable: !!o.spec?.unschedulable,
          roles,
          version: o.status?.nodeInfo?.kubeletVersion || "",
        };
        setNodes((prev) => {
          const list = [...prev];
          const same = (x: Node) => x.name === item.name;
          if (t === "DELETED") return rm(list, same);
          return upsert(list, same, item);
        });
        return;
      }

      if (kind === "Namespace") {
        const item = {
          name: o.metadata?.name || "",
          status: "",
          age: "",
        };
        setNamespaces((prev) => {
          const list = [...prev];
          const same = (x: Namespace) => x.name === item.name;
          if (t === "DELETED") return rm(list, same);
          return upsert(list, same, item);
        });
        return;
      }
    };

    es.addEventListener("multi", handle);

    return () => {
      es.removeEventListener("multi", handle);
      es.close();
    };
  }, []);

  // Per-kind counts for the resource rail badges
  const counts = {
    pods: resourceData.pods.length,
    services: resourceData.services.length,
    deployments: resourceData.deployments.length,
    replicaSets: resourceData.replicaSets.length,
    statefulSets: resourceData.statefulSets.length,
    daemonSets: resourceData.daemonSets.length,
    jobs: resourceData.jobs.length,
    cronJobs: resourceData.cronJobs.length,
    namespaces: namespaces.length,
    nodes: nodes.length,
  };

  return {
    resourceData,
    nodes,
    namespaces,
    loading,
    error,
    lastUpdated,
    connectionState,
    counts,
    recent,
    unavailable,
    fetchData,
  };
}
