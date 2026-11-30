package handlers

import (
	"net/http"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

// NodeHealthInfo is one node's capacity vs current usage. Raw numbers so the
// frontend can draw proportion bars and format once.
type NodeHealthInfo struct {
	Name          string `json:"name"`
	Ready         bool   `json:"ready"`
	CPUUsedMilli  int64  `json:"cpuUsedMilli"`
	CPUAllocMilli int64  `json:"cpuAllocMilli"`
	MemUsedBytes  int64  `json:"memUsedBytes"`
	MemAllocBytes int64  `json:"memAllocBytes"`
}

type NodeHealthResponse struct {
	MetricsAvailable bool             `json:"metricsAvailable"`
	Nodes            []NodeHealthInfo `json:"nodes"`
}

// NodeHealth returns per-node allocatable + used CPU/memory.
// GET /api/health/nodes
// Usage is best-effort: if the metrics API is unavailable it returns nodes with
// allocatable set, used = 0, and metricsAvailable:false — never a 500.
func NodeHealth(client kubernetes.Interface, metrics metricsv.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		nodes, err := client.CoreV1().Nodes().List(r.Context(), metav1.ListOptions{})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}

		// Map node name -> used CPU(milli)/mem(bytes) from metrics-server.
		usedCPU := map[string]int64{}
		usedMem := map[string]int64{}
		metricsAvailable := true
		if nm, err := metrics.MetricsV1beta1().NodeMetricses().List(r.Context(), metav1.ListOptions{}); err == nil {
			for _, m := range nm.Items {
				usedCPU[m.Name] = m.Usage.Cpu().MilliValue()
				usedMem[m.Name] = m.Usage.Memory().Value()
			}
		} else {
			metricsAvailable = false
		}

		out := make([]NodeHealthInfo, 0, len(nodes.Items))
		for _, n := range nodes.Items {
			out = append(out, NodeHealthInfo{
				Name:          n.Name,
				Ready:         nodeReady(n),
				CPUUsedMilli:  usedCPU[n.Name],
				CPUAllocMilli: n.Status.Allocatable.Cpu().MilliValue(),
				MemUsedBytes:  usedMem[n.Name],
				MemAllocBytes: n.Status.Allocatable.Memory().Value(),
			})
		}
		writeJSON(w, http.StatusOK, NodeHealthResponse{MetricsAvailable: metricsAvailable, Nodes: out})
	}
}

func nodeReady(n v1.Node) bool {
	for _, c := range n.Status.Conditions {
		if c.Type == v1.NodeReady {
			return c.Status == v1.ConditionTrue
		}
	}
	return false
}
