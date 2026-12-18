/** Structural fields the watch stream fills from full objects (REST summaries lack them).
 * Used by the cluster map (lib/clusterMap) to build containment and dependency edges. */
/** Pod-spec facts the lint view needs, distilled from a full object (container names per finding, not whole specs). */
export interface PodSpecFacts {
  /** containers without any resource requests / limits */
  noRequests?: string[];
  noLimits?: string[];
  /** containers without readiness / liveness probes */
  noReadiness?: string[];
  noLiveness?: string[];
  /** "container: image" for images that are untagged or use :latest */
  latestImages?: string[];
  /** containers running as uid 0 (explicit) or with runAsNonRoot=false */
  root?: string[];
  privileged?: string[];
}

export interface StructureRefs {
  /** lint facts from the pod spec (workloads and pods without a listed controller only) */
  lint?: PodSpecFacts;
  /** spec.replicas (Deployments, StatefulSets) */
  replicas?: number;
  /** controller owner (pods: ReplicaSet/StatefulSet/DaemonSet/Job/Node; ReplicaSets: Deployment; Jobs: CronJob) */
  ownerKind?: string;
  ownerName?: string;
  /** pod labels, kept only for pods without a controller (owned pods match via their workload) */
  labels?: Record<string, string>;
  /** service spec.selector */
  selector?: Record<string, string>;
  /** workload pod template labels */
  templateLabels?: Record<string, string>;
  /** workload application (part-of > instance > Helm release); see lib/lab/apps.ts. Filled on both the REST and watch paths. */
  app?: string;
  /** PVC claim names mounted by a pod */
  pvcs?: string[];
  /** kubectl-style pod reason (CrashLoopBackOff, ImagePullBackOff, ...) when it differs from the phase */
  reason?: string;
}

export interface Pod extends StructureRefs {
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

export interface Service extends StructureRefs {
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

export interface Deployment extends StructureRefs {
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

export interface ReplicaSet extends StructureRefs {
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

export interface StatefulSet extends StructureRefs {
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

export interface DaemonSet extends StructureRefs {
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

export interface Job extends StructureRefs {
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
  app?: string;
  lint?: PodSpecFacts;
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
