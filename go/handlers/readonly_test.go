package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/silasschroeder/licht/go/config"
)

func TestReadOnlyGuard(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) })
	cases := []struct {
		method, path string
		roWant       int
	}{
		{"GET", "/api/pods", 200},
		{"GET", "/api/yaml", 200},
		{"GET", "/api/capabilities", 200},
		{"POST", "/api/scale", 403},
		{"POST", "/api/restart", 403},
		{"POST", "/api/rollback", 403},
		{"POST", "/api/resource", 403},
		{"DELETE", "/api/resource", 403},
		{"PUT", "/api/yaml", 403},
		{"GET", "/api/pods/exec", 403},
		{"POST", "/api/ai/chat", 200},
		{"GET", "/index.html", 200},
	}
	for _, c := range cases {
		for _, enabled := range []bool{true, false} {
			rec := httptest.NewRecorder()
			ReadOnlyGuard(enabled)(ok).ServeHTTP(rec, httptest.NewRequest(c.method, c.path, nil))
			want := c.roWant
			if !enabled {
				want = 200
			}
			if rec.Code != want {
				t.Errorf("%s %s readOnly=%v: code=%d want %d", c.method, c.path, enabled, rec.Code, want)
			}
		}
	}
}

func TestCapabilities(t *testing.T) {
	rec := httptest.NewRecorder()
	Capabilities(&config.Config{ReadOnly: true, AIEnabled: true, AIBaseURL: "http://x", AIModel: "m"}, nil)(rec, httptest.NewRequest("GET", "/api/capabilities", nil))
	for _, want := range []string{`"readOnly":true`, `"ai":true`, `"metrics":false`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("body=%s missing %s", rec.Body.String(), want)
		}
	}
}
