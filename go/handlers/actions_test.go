package handlers

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/kubernetes/fake"
)

func TestDeleteResource(t *testing.T) {
	client := fake.NewSimpleClientset(&corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "default"},
	})
	req := httptest.NewRequest("DELETE", "/api/resource?kind=Pod&namespace=default&name=web", nil)
	rec := httptest.NewRecorder()
	DeleteResource(client)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	_, err := client.CoreV1().Pods("default").Get(context.Background(), "web", metav1.GetOptions{})
	if !errors.IsNotFound(err) {
		t.Errorf("pod still exists after delete (err=%v)", err)
	}
}

func TestRestartResourceSetsAnnotation(t *testing.T) {
	client := fake.NewSimpleClientset(&appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "default"},
	})
	body := `{"kind":"Deployment","namespace":"default","name":"web"}`
	req := httptest.NewRequest("POST", "/api/restart", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	RestartResource(client)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	dep, err := client.AppsV1().Deployments("default").Get(context.Background(), "web", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get deployment: %v", err)
	}
	if _, ok := dep.Spec.Template.ObjectMeta.Annotations["kubectl.kubernetes.io/restartedAt"]; !ok {
		t.Errorf("restartedAt annotation not set; annotations=%v", dep.Spec.Template.ObjectMeta.Annotations)
	}
}

func TestScaleResourceRejectsNegative(t *testing.T) {
	body := `{"kind":"Deployment","namespace":"default","name":"web","replicas":-1}`
	req := httptest.NewRequest("POST", "/api/scale", strings.NewReader(body))
	rec := httptest.NewRecorder()
	ScaleResource(fake.NewSimpleClientset())(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 for negative replicas", rec.Code)
	}
}
