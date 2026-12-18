package handlers

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	v1 "k8s.io/api/core/v1"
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

// ClusterEvent is one event in the cluster-wide feed, with the object it is about.
type ClusterEvent struct {
	EventInfo
	Namespace string `json:"namespace"`
	Kind      string `json:"kind"`
	Object    string `json:"object"`
	// Time is the last occurrence, RFC3339 (UTC); the feed is sorted by it, newest first.
	Time string `json:"time"`
}

const (
	defaultFeedLimit = 300
	maxFeedLimit     = 2000
)

func eventTime(e *v1.Event) time.Time {
	switch {
	case !e.LastTimestamp.IsZero():
		return e.LastTimestamp.Time
	case !e.EventTime.IsZero():
		return e.EventTime.Time
	case e.Series != nil && !e.Series.LastObservedTime.IsZero():
		return e.Series.LastObservedTime.Time
	}
	return e.CreationTimestamp.Time
}

// GetClusterEvents returns events from every namespace, newest first.
// GET /api/events/all?type=Warning|Normal&namespace=<ns>&limit=<n>
func GetClusterEvents(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		typ := strings.TrimSpace(q.Get("type"))
		if typ != "" && typ != "Warning" && typ != "Normal" {
			writeError(w, http.StatusBadRequest, "type must be Warning or Normal")
			return
		}
		limit := defaultFeedLimit
		if v := q.Get("limit"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 {
				writeError(w, http.StatusBadRequest, "invalid limit")
				return
			}
			limit = n
		}
		if limit > maxFeedLimit {
			limit = maxFeedLimit
		}

		opts := metav1.ListOptions{}
		if typ != "" {
			opts.FieldSelector = fields.Set{"type": typ}.AsSelector().String()
		}
		list, err := client.CoreV1().Events(strings.TrimSpace(q.Get("namespace"))).List(r.Context(), opts)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		items := list.Items
		sort.SliceStable(items, func(i, j int) bool { return eventTime(&items[i]).After(eventTime(&items[j])) })
		if len(items) > limit {
			items = items[:limit]
		}
		out := make([]ClusterEvent, 0, len(items))
		for i := range items {
			e := &items[i]
			t := eventTime(e)
			count := e.Count
			if e.Series != nil && e.Series.Count > count {
				count = e.Series.Count
			}
			ns := e.InvolvedObject.Namespace
			if ns == "" {
				ns = e.Namespace
			}
			out = append(out, ClusterEvent{
				EventInfo: EventInfo{
					Type: e.Type, Reason: e.Reason, Message: e.Message, Count: count,
					Age: calculateAge(t), LastSeen: t.Format("2006-01-02 15:04:05"),
				},
				Namespace: ns,
				Kind:      e.InvolvedObject.Kind,
				Object:    e.InvolvedObject.Name,
				Time:      t.UTC().Format(time.RFC3339),
			})
		}
		writeJSONList(w, out)
	}
}
