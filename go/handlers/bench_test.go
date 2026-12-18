package handlers

import (
	"context"
	"fmt"
	"net/http/httptest"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

// 10k pods across 100 nodes / 20 namespaces: the scale target from perf/budgets.json.
func fakeScaleClient(b *testing.B) *fake.Clientset {
	b.Helper()
	objs := make([]runtime.Object, 0, 10000)
	for i := 0; i < 10000; i++ {
		objs = append(objs, &corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("pod-%d", i), Namespace: fmt.Sprintf("ns-%d", i%20), Labels: map[string]string{"app": "a"}},
			Spec:       corev1.PodSpec{NodeName: fmt.Sprintf("node-%d", i%100), Containers: []corev1.Container{{Name: "c", Image: "img"}}},
			Status:     corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: "c", Ready: true}}},
		})
	}
	return fake.NewSimpleClientset(objs...)
}

func BenchmarkListPods10k(b *testing.B) {
	client := fakeScaleClient(b)
	h := MakeResourceHandler(client, FetchPods)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("GET", "/api/pods", nil).WithContext(context.Background()))
		if w.Code != 200 {
			b.Fatalf("status %d", w.Code)
		}
	}
}

func BenchmarkTopology10k(b *testing.B) {
	client := fakeScaleClient(b)
	h := MakeResourceHandler(client, FetchTopology)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("GET", "/api/topology", nil).WithContext(context.Background()))
		if w.Code != 200 {
			b.Fatalf("status %d", w.Code)
		}
	}
}
