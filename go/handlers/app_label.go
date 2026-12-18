package handlers

// App grouping for the cluster map's "Apps" view: workloads are grouped across namespaces by the
// recommended label app.kubernetes.io/part-of, then app.kubernetes.io/instance, then the Helm release
// annotation. The frontend (lib/clusterMap/appOf.ts) applies the same order to watch-stream objects.
const (
	labelPartOf   = "app.kubernetes.io/part-of"
	labelInstance = "app.kubernetes.io/instance"
	annoHelmRel   = "meta.helm.sh/release-name"
)

// appOf returns the application a workload belongs to, or "" when it carries none of the three markers.
func appOf(labels, annotations map[string]string) string {
	if v := labels[labelPartOf]; v != "" {
		return v
	}
	if v := labels[labelInstance]; v != "" {
		return v
	}
	return annotations[annoHelmRel]
}
