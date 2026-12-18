import type { CRDInfo, ResourceType } from "@/types/kubernetes";
import type { RailView } from "../../components/AppShell";

export const RESOURCE_KINDS: ResourceType[] = [
  "pods",
  "services",
  "deployments",
  "replicaSets",
  "statefulSets",
  "daemonSets",
  "jobs",
  "cronJobs",
  "persistentVolumeClaims",
  "persistentVolumes",
  "storageClasses",
  "ingresses",
  "horizontalPodAutoscalers",
  "configMaps",
  "secrets",
  "serviceAccounts",
  "roles",
  "clusterRoles",
  "roleBindings",
  "clusterRoleBindings",
];

const STATIC_TITLES: Record<string, string> = {
  home: "Home",
  health: "Health",
  events: "Cluster Events",
  ops: "AI Ops",
  lint: "Cluster Lint",
  namespaces: "Namespaces",
  nodes: "Nodes",
  pods: "Pods",
  deployments: "Deployments",
  services: "Services",
  replicaSets: "ReplicaSets",
  statefulSets: "StatefulSets",
  daemonSets: "DaemonSets",
  jobs: "Jobs",
  cronJobs: "CronJobs",
  persistentVolumeClaims: "Persistent Volume Claims",
  persistentVolumes: "Persistent Volumes",
  storageClasses: "Storage Classes",
  ingresses: "Ingresses",
  horizontalPodAutoscalers: "Horizontal Pod Autoscalers",
  configMaps: "ConfigMaps",
  secrets: "Secrets",
  serviceAccounts: "Service Accounts",
  roles: "Roles",
  clusterRoles: "Cluster Roles",
  roleBindings: "Role Bindings",
  clusterRoleBindings: "Cluster Role Bindings",
  helm: "Helm Releases",
};

export function viewTitle(view: RailView, crds: CRDInfo[]): string {
  if (view.startsWith("crd:")) {
    const crd = crds.find((c) => c.name === view.slice(4));
    return crd ? crd.kind : view.slice(4);
  }
  return STATIC_TITLES[view] ?? view;
}

/** The CRD behind a `crd:` rail view, if any. */
export function crdForView(view: RailView, crds: CRDInfo[]): CRDInfo | null {
  if (!view.startsWith("crd:")) return null;
  return crds.find((c) => c.name === view.slice(4)) ?? null;
}
