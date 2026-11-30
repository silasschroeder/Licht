package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestCreateResource(t *testing.T) {
	tests := []struct {
		name       string
		body       string
		wantStatus int
		verify     func(t *testing.T, client *fake.Clientset)
	}{
		{
			name: "creates deployment",
			body: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: default
spec:
  replicas: 1
`,
			wantStatus: http.StatusCreated,
			verify: func(t *testing.T, client *fake.Clientset) {
				_, err := client.AppsV1().Deployments("default").Get(context.Background(), "web", metav1.GetOptions{})
				if err != nil {
					t.Errorf("deployment not created: %v", err)
				}
			},
		},
		{
			name: "creates ingress",
			body: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: site
  namespace: default
`,
			wantStatus: http.StatusCreated,
			verify: func(t *testing.T, client *fake.Clientset) {
				_, err := client.NetworkingV1().Ingresses("default").Get(context.Background(), "site", metav1.GetOptions{})
				if err != nil {
					t.Errorf("ingress not created: %v", err)
				}
			},
		},
		{
			name:       "rejects missing kind",
			body:       "metadata:\n  name: x\n",
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "rejects missing name",
			body:       "apiVersion: v1\nkind: ConfigMap\n",
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := fake.NewClientset()
			req := httptest.NewRequest(http.MethodPost, "/api/resource", strings.NewReader(tt.body))
			rec := httptest.NewRecorder()

			CreateResource(client).ServeHTTP(rec, req)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d (body: %s)", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.verify != nil {
				tt.verify(t, client)
			}
		})
	}
}
