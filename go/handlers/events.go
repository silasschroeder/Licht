package handlers

import (
	"net/http"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/client-go/kubernetes"
)

// EventInfo is one Kubernetes event, trimmed to what the drawer shows.
type EventInfo struct {
	Type     string `json:"type"`
	Reason   string `json:"reason"`
	Message  string `json:"message"`
	Count    int32  `json:"count"`
	Age      string `json:"age"`
	LastSeen string `json:"lastSeen"`
}

// GetEvents returns the events for one object.
// GET /api/events?namespace=<ns>&kind=<Kind>&name=<name>
func GetEvents(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		ns := strings.TrimSpace(q.Get("namespace"))
		kind := strings.TrimSpace(q.Get("kind"))
		name := strings.TrimSpace(q.Get("name"))
		if name == "" {
			writeError(w, http.StatusBadRequest, "missing name")
			return
		}

		sel := fields.Set{"involvedObject.name": name}
		if kind != "" {
			sel["involvedObject.kind"] = kind
		}
		list, err := client.CoreV1().Events(ns).List(r.Context(), metav1.ListOptions{
			FieldSelector: sel.AsSelector().String(),
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}

		events := make([]EventInfo, 0, len(list.Items))
		for _, e := range list.Items {
			last := e.LastTimestamp.Time
			if last.IsZero() {
				last = e.CreationTimestamp.Time
			}
			events = append(events, EventInfo{
				Type:     e.Type,
				Reason:   e.Reason,
				Message:  e.Message,
				Count:    e.Count,
				Age:      calculateAge(last),
				LastSeen: last.Format("2006-01-02 15:04:05"),
			})
		}
		writeJSONList(w, events)
	}
}
