package handlers

import (
	"net/http"
	"strconv"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

// PodMetricsResponse carries per-pod usage, plus an availability flag so the
// frontend can show a hint when metrics-server is not installed.
type PodMetricsResponse struct {
	Available bool                 `json:"available"`
	Items     map[string]PodUsage  `json:"items"`
}

type PodUsage struct {
	CPU    string `json:"cpu"`    // e.g. "12m"
	Memory string `json:"memory"` // e.g. "34Mi"
}

// GetPodMetrics returns CPU/memory for pods in a namespace.
// GET /api/metrics/pods?namespace=<ns>
// If the metrics API is unavailable (no metrics-server, RBAC denied, etc.) it
// returns {available:false} with 200, never an error — the UI degrades to "—".
func GetPodMetrics(metrics metricsv.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ns := strings.TrimSpace(r.URL.Query().Get("namespace"))

		list, err := metrics.MetricsV1beta1().PodMetricses(ns).List(r.Context(), metav1.ListOptions{})
		if err != nil {
			writeJSON(w, http.StatusOK, PodMetricsResponse{Available: false, Items: map[string]PodUsage{}})
			return
		}

		items := make(map[string]PodUsage, len(list.Items))
		for _, pm := range list.Items {
			// Sum the pod's containers.
			cpu := int64(0)
			mem := int64(0)
			for _, c := range pm.Containers {
				cpu += c.Usage.Cpu().MilliValue()
				mem += c.Usage.Memory().Value()
			}
			items[pm.Name] = PodUsage{
				CPU:    formatMilliCPU(cpu),
				Memory: formatMem(mem),
			}
		}
		writeJSON(w, http.StatusOK, PodMetricsResponse{Available: true, Items: items})
	}
}

func formatMilliCPU(milli int64) string {
	return strconv.FormatInt(milli, 10) + "m"
}

func formatMem(bytes int64) string {
	return strconv.FormatInt(bytes/(1024*1024), 10) + "Mi"
}
