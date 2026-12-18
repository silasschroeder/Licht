package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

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

func feedEvent(name, ns, typ, kind, obj string, ago time.Duration) *corev1.Event {
	return &corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: name, Namespace: ns},
		InvolvedObject: corev1.ObjectReference{Kind: kind, Name: obj, Namespace: ns},
		Type:           typ,
		Reason:         "R-" + name,
		LastTimestamp:  metav1.NewTime(time.Now().Add(-ago)),
	}
}

func getFeed(t *testing.T, client *fake.Clientset, query string) (int, []ClusterEvent) {
	t.Helper()
	rec := httptest.NewRecorder()
	GetClusterEvents(client)(rec, httptest.NewRequest("GET", "/api/events/all?"+query, nil))
	if rec.Code != http.StatusOK {
		return rec.Code, nil
	}
	var out []ClusterEvent
	if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return rec.Code, out
}

func TestGetClusterEventsNewestFirstAcrossNamespaces(t *testing.T) {
	client := fake.NewSimpleClientset(
		feedEvent("old", "a", "Normal", "Pod", "p1", 3*time.Hour),
		feedEvent("new", "b", "Warning", "Deployment", "d1", time.Minute),
		feedEvent("mid", "c", "Normal", "Node", "n1", time.Hour),
	)
	code, out := getFeed(t, client, "")
	if code != 200 || len(out) != 3 {
		t.Fatalf("code=%d len=%d", code, len(out))
	}
	if out[0].Reason != "R-new" || out[1].Reason != "R-mid" || out[2].Reason != "R-old" {
		t.Errorf("not newest first: %v %v %v", out[0].Reason, out[1].Reason, out[2].Reason)
	}
	if out[0].Namespace != "b" || out[0].Kind != "Deployment" || out[0].Object != "d1" {
		t.Errorf("involved object lost: %+v", out[0])
	}
}

func TestGetClusterEventsLimitAndValidation(t *testing.T) {
	client := fake.NewSimpleClientset(
		feedEvent("e1", "a", "Normal", "Pod", "p", time.Minute),
		feedEvent("e2", "a", "Normal", "Pod", "p", 2*time.Minute),
		feedEvent("e3", "a", "Normal", "Pod", "p", 3*time.Minute),
	)
	if _, out := getFeed(t, client, "limit=2"); len(out) != 2 || out[0].Reason != "R-e1" {
		t.Errorf("limit not applied: %+v", out)
	}
	for _, q := range []string{"type=Bogus", "limit=0", "limit=abc"} {
		if code, _ := getFeed(t, client, q); code != http.StatusBadRequest {
			t.Errorf("%s: code=%d, want 400", q, code)
		}
	}
}
