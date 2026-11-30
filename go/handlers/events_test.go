package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestGetEvents(t *testing.T) {
	client := fake.NewSimpleClientset(&corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: "web.1", Namespace: "default"},
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Name: "web"},
		Type:           "Warning",
		Reason:         "BackOff",
		Message:        "Back-off restarting failed container",
		Count:          3,
		LastTimestamp:  metav1.Now(),
	})

	req := httptest.NewRequest("GET", "/api/events?namespace=default&kind=Pod&name=web", nil)
	rec := httptest.NewRecorder()
	GetEvents(client)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var events []EventInfo
	if err := json.NewDecoder(rec.Body).Decode(&events); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("got %d events, want 1", len(events))
	}
	if events[0].Reason != "BackOff" || events[0].Type != "Warning" || events[0].Count != 3 {
		t.Errorf("event shaped wrong: %+v", events[0])
	}
}

func TestGetEventsMissingName(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/events?namespace=default", nil)
	rec := httptest.NewRecorder()
	GetEvents(fake.NewSimpleClientset())(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
}
