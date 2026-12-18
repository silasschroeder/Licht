// Application grouping for the cluster map's "Apps" view. A workload belongs to the app named by the
// recommended label app.kubernetes.io/part-of, else app.kubernetes.io/instance, else the Helm release
// annotation. Mirrors appOf in go/handlers/app_label.go, so the REST summaries and the watch stream agree.
export const UNGROUPED = "(ungrouped)";
export const PART_OF = "app.kubernetes.io/part-of";
export const INSTANCE = "app.kubernetes.io/instance";
export const HELM_RELEASE = "meta.helm.sh/release-name";

export const appOf = (labels?: Record<string, string> | null, annotations?: Record<string, string> | null): string | undefined =>
  labels?.[PART_OF] || labels?.[INSTANCE] || annotations?.[HELM_RELEASE] || undefined;

export const appId = (name: string) => `app/${name}`;
