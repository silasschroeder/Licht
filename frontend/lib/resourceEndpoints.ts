import type { ResourceType } from "@/types/kubernetes";

/** REST list endpoint per resource type (all accept ?labelSelector=). */
export const LIST_ENDPOINT: Record<ResourceType, string> = {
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
};

export const rowKey = (o: { namespace?: string; name?: string }) =>
  `${o.namespace || ""}/${o.name || ""}`;
