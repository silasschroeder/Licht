package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/kubernetes/fake"
	metricsapi "k8s.io/metrics/pkg/apis/metrics/v1beta1"
	metricsfake "k8s.io/metrics/pkg/client/clientset/versioned/fake"
)

func newNode(name string, ready bool) *corev1.Node {
	cond := corev1.ConditionFalse
	if ready {
		cond = corev1.ConditionTrue
	}
	return &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Status: corev1.NodeStatus{
			Allocatable: corev1.ResourceList{
				"cpu":    resource.MustParse("4"),
				"memory": resource.MustParse("8Gi"),
			},
			Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: cond}},
		},
	}
}

func TestNodeHealth(t *testing.T) {
	client := fake.NewSimpleClientset(newNode("n1", true))
	// The metrics fake's object tracker does not serve seeded NodeMetrics on
	// List, so stub the list reaction directly (how client-go metrics tests do it).
	metrics := metricsfake.NewSimpleClientset()
	metrics.PrependReactor("list", "nodes", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &metricsapi.NodeMetricsList{Items: []metricsapi.NodeMetrics{{
			ObjectMeta: metav1.ObjectMeta{Name: "n1"},
			Usage: corev1.ResourceList{
				"cpu":    resource.MustParse("500m"),
				"memory": resource.MustParse("1Gi"),
			},
		}}}, nil
	})

	rec := httptest.NewRecorder()
	NodeHealth(client, metrics)(rec, httptest.NewRequest("GET", "/api/health/nodes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var resp NodeHealthResponse
	json.Unmarshal(rec.Body.Bytes(), &resp)
	if !resp.MetricsAvailable || len(resp.Nodes) != 1 {
		t.Fatalf("unexpected: %+v", resp)
	}
	n := resp.Nodes[0]
	if !n.Ready || n.CPUAllocMilli != 4000 || n.CPUUsedMilli != 500 || n.MemUsedBytes != 1<<30 {
		t.Errorf("node shaped wrong: %+v", n)
	}
}

func TestNodeHealthMetricsUnavailable(t *testing.T) {
	client := fake.NewSimpleClientset(newNode("n1", true))
	metrics := metricsfake.NewSimpleClientset()
	metrics.PrependReactor("list", "nodes", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("metrics API not available")
	})

	rec := httptest.NewRecorder()
	NodeHealth(client, metrics)(rec, httptest.NewRequest("GET", "/api/health/nodes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 even without metrics", rec.Code)
	}
	var resp NodeHealthResponse
	json.Unmarshal(rec.Body.Bytes(), &resp)
	if resp.MetricsAvailable {
		t.Error("metricsAvailable should be false")
	}
	if len(resp.Nodes) != 1 || resp.Nodes[0].CPUAllocMilli != 4000 || resp.Nodes[0].CPUUsedMilli != 0 {
		t.Errorf("expected alloc with zero used: %+v", resp.Nodes)
	}
}
