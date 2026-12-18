package handlers

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes/fake"
)

func TestLogOptionsFromQuery(t *testing.T) {
	o, err := logOptionsFromQuery(url.Values{})
	if err != nil || !o.Follow || o.Previous || o.Timestamps || o.SinceSeconds != nil || o.TailLines == nil || *o.TailLines != 500 {
		t.Fatalf("defaults wrong: %+v err=%v", o, err)
	}
	o, err = logOptionsFromQuery(url.Values{"previous": {"true"}, "timestamps": {"true"}, "since": {"5m"}, "tail": {"all"}})
	if err != nil || o.Follow || !o.Previous || !o.Timestamps || o.SinceSeconds == nil || *o.SinceSeconds != 300 || o.TailLines != nil {
		t.Fatalf("passthrough wrong: %+v err=%v", o, err)
	}
	o, _ = logOptionsFromQuery(url.Values{"since": {"all"}, "tail": {"100"}})
	if o.SinceSeconds != nil || *o.TailLines != 100 {
		t.Fatalf("since=all/tail=100 wrong: %+v", o)
	}
	for _, bad := range []url.Values{
		{"since": {"banana"}}, {"since": {"0s"}}, {"since": {"-5m"}}, {"since": {"9999h"}},
		{"tail": {"0"}}, {"tail": {"-1"}}, {"tail": {"x"}}, {"tail": {"1000000"}},
		{"previous": {"yes"}}, {"timestamps": {"1"}},
	} {
		if _, err := logOptionsFromQuery(bad); err == nil {
			t.Errorf("expected error for %v", bad)
		}
	}
}

func TestStreamPodLogsValidation(t *testing.T) {
	h := StreamPodLogs(fake.NewSimpleClientset())
	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/api/pods/logs?namespace=a&name=b&since=bad", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("code=%d want 400", rec.Code)
	}
	rec = httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/api/pods/logs?namespace=a&name=b&previous=true&timestamps=true&since=1h&tail=10", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "event: log") {
		t.Fatalf("code=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestDownloadPodLogs(t *testing.T) {
	h := StreamPodLogs(fake.NewSimpleClientset())

	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/api/pods/logs?namespace=a&name=web-1&container=app+x&tail=all&download=1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("code=%d body=%q", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("content-type=%q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd != `attachment; filename="web-1-app_x.log"` {
		t.Errorf("content-disposition=%q (filename must be sanitized)", cd)
	}
	body := rec.Body.String()
	if body == "" || strings.Contains(body, "event:") {
		t.Errorf("want raw log text, not SSE: %q", body)
	}

	rec = httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/api/pods/logs?namespace=a&name=web-1&previous=true&download=1", nil))
	if cd := rec.Header().Get("Content-Disposition"); !strings.Contains(cd, "web-1-previous.log") {
		t.Errorf("previous filename: %q", cd)
	}

	// Validation still applies in download mode.
	rec = httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/api/pods/logs?namespace=a&name=b&tail=0&download=1", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("code=%d want 400", rec.Code)
	}
}
