import type { ResourceType } from "@/types/kubernetes";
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
  "ingresses",
  "horizontalPodAutoscalers",
  "configMaps",
  "secrets",
];

export const VIEW_TITLES: Record<RailView, string> = {
  home: "Home",
  health: "Health",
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
  ingresses: "Ingresses",
  horizontalPodAutoscalers: "Horizontal Pod Autoscalers",
  configMaps: "ConfigMaps",
  secrets: "Secrets",
};
