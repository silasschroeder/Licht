export interface Pod {
  name: string;
  namespace: string;
  ready: string;
  status: string;
  restart: number;
  age: string;
  ip: string;
  node: string;
  createdAt?: string | null;
  uid?: string;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
  spec?: {
    containers?: any[];
    initContainers?: any[];
    nodeName?: string;
  };
  status_obj?: {
    phase?: string;
    podIP?: string;
    containerStatuses?: any[];
    initContainerStatuses?: any[];
    startTime?: string;
  };
}

export interface Service {
  name: string;
  namespace: string;
  type: string;
  clusterIP: string;
  externalIPs: string;
  ports: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface Deployment {
  name: string;
  namespace: string;
  ready: string;
  upToDate: string;
  available: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface Node {
  name: string;
  status: string;
  /** cordoned (spec.unschedulable) */
  unschedulable?: boolean;
  roles: string;
  age: string;
  version: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    creationTimestamp?: string;
  };
  Name?: string;
}

export interface Namespace {
  name: string;
  status: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    creationTimestamp?: string;
  };
  Name?: string;
}

export interface ReplicaSet {
  name: string;
  namespace: string;
  desired: string;
  current: string;
  ready: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface StatefulSet {
  name: string;
  namespace: string;
  ready: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface DaemonSet {
  name: string;
  namespace: string;
  desired: string;
  current: string;
  ready: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface Job {
  name: string;
  namespace: string;
  completions: string;
  duration: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface CronJob {
  name: string;
  namespace: string;
  schedule: string;
  suspend: boolean;
  active: number;
  lastSchedule: string;
  age: string;
  createdAt?: string | null;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
  };
}

export interface PersistentVolumeClaim {
  name: string;
  namespace: string;
  status: string;
  volume: string;
  capacity: string;
  storageClass: string;
  age: string;
  createdAt?: string | null;
}

export interface PersistentVolume {
  name: string;
  capacity: string;
  accessModes: string;
  status: string;
  claim: string;
  storageClass: string;
  age: string;
  createdAt?: string | null;
}

export interface StorageClass {
  name: string;
  provisioner: string;
  reclaimPolicy: string;
  volumeBindingMode: string;
  allowExpansion: boolean;
  isDefault: boolean;
  age: string;
  createdAt?: string | null;
}

export interface Ingress {
  name: string;
  namespace: string;
  class: string;
  hosts: string;
  age: string;
  createdAt?: string | null;
}

export interface HorizontalPodAutoscaler {
  name: string;
  namespace: string;
  reference: string;
  minPods: number;
  maxPods: number;
  replicas: number;
  age: string;
  createdAt?: string | null;
}

export interface ConfigMap {
  name: string;
  namespace: string;
  keys: string[];
  age: string;
  createdAt?: string | null;
}

export interface Secret {
  name: string;
  namespace: string;
  type: string;
  keys: string[];
  age: string;
  createdAt?: string | null;
}

export interface ServiceAccount {
  name: string;
  namespace: string;
  secrets: number;
  age: string;
  createdAt?: string | null;
}

export interface Role {
  name: string;
  namespace?: string; // absent for ClusterRole
  rules: number;
  age: string;
  createdAt?: string | null;
}

export interface RoleBinding {
  name: string;
  namespace?: string; // absent for ClusterRoleBinding
  role: string;
  subjects: string;
  age: string;
  createdAt?: string | null;
}

export interface ResourceData {
  pods: Pod[];
  services: Service[];
  deployments: Deployment[];
  replicaSets: ReplicaSet[];
  statefulSets: StatefulSet[];
  daemonSets: DaemonSet[];
  jobs: Job[];
  cronJobs: CronJob[];
  persistentVolumeClaims: PersistentVolumeClaim[];
  persistentVolumes: PersistentVolume[];
  storageClasses: StorageClass[];
  ingresses: Ingress[];
  horizontalPodAutoscalers: HorizontalPodAutoscaler[];
  configMaps: ConfigMap[];
  secrets: Secret[];
  serviceAccounts: ServiceAccount[];
  roles: Role[];
  clusterRoles: Role[];
  roleBindings: RoleBinding[];
  clusterRoleBindings: RoleBinding[];
}

export type ResourceType =
  | "pods"
  | "services"
  | "deployments"
  | "replicaSets"
  | "statefulSets"
  | "daemonSets"
  | "jobs"
  | "cronJobs"
  | "persistentVolumeClaims"
  | "persistentVolumes"
  | "storageClasses"
  | "ingresses"
  | "horizontalPodAutoscalers"
  | "configMaps"
  | "secrets"
  | "serviceAccounts"
  | "roles"
  | "clusterRoles"
  | "roleBindings"
  | "clusterRoleBindings";

export type ResourceItem =
  | Pod
  | Service
  | Deployment
  | ReplicaSet
  | StatefulSet
  | DaemonSet
  | Job
  | CronJob
  | PersistentVolumeClaim
  | PersistentVolume
  | StorageClass
  | Ingress
  | HorizontalPodAutoscaler
  | ConfigMap
  | Secret
  | ServiceAccount
  | Role
  | RoleBinding;

// --- Custom resources (CRD browsing, read-only) ---

export interface CRDColumn {
  name: string;
  type: string;
  jsonPath: string;
}

export interface CRDInfo {
  name: string; // plural.group
  group: string;
  version: string;
  kind: string;
  plural: string;
  scope: "Namespaced" | "Cluster";
  shortNames: string[];
  columns: CRDColumn[];
}

export interface CustomResourceRow {
  name: string;
  namespace: string;
  createdAt: string;
  cells: Record<string, string>;
}

export interface CustomResourceList {
  columns: CRDColumn[];
  scope: "Namespaced" | "Cluster";
  items: CustomResourceRow[];
}

/** Locates a custom resource type for the API (/api/custom/{group}/{version}/{plural}). */
export interface CustomRef {
  group: string;
  version: string;
  plural: string;
}

// --- Helm releases (read-only metadata) ---

export interface HelmRelease {
  name: string;
  namespace: string;
  chart: string;
  version: string;
  appVersion: string;
  status: string;
  revision: number;
  updated: string;
}
