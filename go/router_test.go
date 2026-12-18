package main

import (
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/silasschroeder/licht/go/config"
	"github.com/silasschroeder/licht/go/handlers"
)

type route struct{ method, path string }

// apiRoutes enumerates every /api route registered in newRouter. Handlers are
// built with nil clients: they are never invoked unless the guard lets a
// request through (which is what the tests assert must not happen).
func apiRoutes(t *testing.T, cfg *config.Config) (*mux.Router, []route) {
	t.Helper()
	r := newRouter(cfg, nil, nil, nil, nil, t.TempDir())
	var out []route
	err := r.Walk(func(rt *mux.Route, _ *mux.Router, _ []*mux.Route) error {
		path, perr := rt.GetPathTemplate()
		if perr != nil {
			return nil
		}
		methods, _ := rt.GetMethods()
		if len(methods) == 0 || len(path) < 5 || path[:5] != "/api/" {
			return nil
		}
		for _, m := range methods {
			out = append(out, route{m, path})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) < 20 {
		t.Fatalf("route walk found only %d /api routes", len(out))
	}
	return r, out
}

// knownReadRoutes is the reviewed allow-list of GET routes that are safe in
// read-only mode. Adding a GET route that mutates state (or a new route of any
// kind) forces an explicit decision here: either list it as read-only, or add it
// to handlers.readOnlyBlockedGET.
var knownReadRoutes = map[string]bool{
	"/api/capabilities": true, "/api/pods": true, "/api/topology": true, "/api/nodes": true, "/api/namespaces": true,
	"/api/services": true, "/api/deployments": true, "/api/replicasets": true,
	"/api/statefulsets": true, "/api/daemonsets": true, "/api/jobs": true, "/api/cronjobs": true,
	"/api/persistentvolumeclaims": true, "/api/persistentvolumes": true, "/api/storageclasses": true, "/api/ingresses": true,
	"/api/horizontalpodautoscalers": true, "/api/configmaps": true, "/api/secrets": true,
	"/api/serviceaccounts": true, "/api/roles": true, "/api/clusterroles": true,
	"/api/rolebindings": true, "/api/clusterrolebindings": true,
	"/api/yaml": true, "/api/crds": true, "/api/custom/{group}/{version}/{plural}": true,
	"/api/custom/{group}/{version}/{plural}/{name}/yaml": true, "/api/helm/releases": true, "/api/rollout/history": true, "/api/watch/pods": true, "/api/watch/stream": true,
	"/api/pods/logs": true, "/api/pods/containers": true, "/api/events": true, "/api/events/all": true,
	"/api/ai/status": true, "/api/metrics/pods": true, "/api/health/nodes": true,
	"/api/ops/incidents": true, "/api/ops/audit": true, "/api/ops/settings": true,
}

// Every non-GET route (and every GET that is not a reviewed read) must be
// answered 403 by the read-only guard before reaching its handler.
func TestReadOnlyCoversEveryWriteRoute(t *testing.T) {
	r, routes := apiRoutes(t, &config.Config{ReadOnly: true})
	var blocked []string
	for _, rt := range routes {
		isRead := (rt.method == "GET" || rt.method == "HEAD") && knownReadRoutes[rt.path]
		if rt.method == "POST" && rt.path == "/api/ai/chat" {
			isRead = true // proposes only; never touches the cluster
		}
		if isRead {
			if handlers.IsWriteRoute(rt.method, rt.path) {
				t.Errorf("%s %s is listed read-only but the guard classifies it as a write", rt.method, rt.path)
			}
			continue
		}
		blocked = append(blocked, rt.method+" "+rt.path)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(rt.method, rt.path, nil))
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s: code=%d, want 403 in read-only mode (new route? add it to knownReadRoutes only if it is truly read-only)", rt.method, rt.path, rec.Code)
		}
	}
	sort.Strings(blocked)
	t.Logf("blocked in read-only mode: %v", blocked)
	for _, must := range []string{"DELETE /api/resource", "POST /api/resource", "PUT /api/yaml", "POST /api/scale", "POST /api/restart", "POST /api/rollback", "POST /api/nodes/cordon", "POST /api/nodes/drain", "GET /api/pods/exec"} {
		found := false
		for _, b := range blocked {
			found = found || b == must
		}
		if !found {
			t.Errorf("expected %q among guarded routes", must)
		}
	}
}

// With read-only off, the guard must not interfere.
func TestReadOnlyOffDoesNotBlock(t *testing.T) {
	r, _ := apiRoutes(t, &config.Config{})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/capabilities", nil))
	if rec.Code != 200 {
		t.Fatalf("capabilities code=%d", rec.Code)
	}
}

// Every non-GET /api route must refuse the content types a cross-site page can
// send without a CORS preflight (text/plain, form, multipart). The refusal
// happens in middleware, before the handler (which here has nil clients) runs.
func TestEveryWriteRouteRejectsSimpleContentTypes(t *testing.T) {
	r, routes := apiRoutes(t, &config.Config{})
	n := 0
	for _, rt := range routes {
		if rt.method == "GET" || rt.method == "HEAD" || rt.method == "OPTIONS" {
			continue
		}
		n++
		for _, ct := range []string{"text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"} {
			req := httptest.NewRequest(rt.method, rt.path, strings.NewReader(`{}`))
			req.Header.Set("Content-Type", ct)
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnsupportedMediaType {
				t.Errorf("%s %s with %q: code=%d, want 415", rt.method, rt.path, ct, rec.Code)
			}
		}
		// No Content-Type: refused for every method that carries a body.
		if rt.method != "DELETE" {
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, httptest.NewRequest(rt.method, rt.path, nil))
			if rec.Code != http.StatusUnsupportedMediaType {
				t.Errorf("%s %s without Content-Type: code=%d, want 415", rt.method, rt.path, rec.Code)
			}
		}
	}
	if n < 10 {
		t.Fatalf("only %d write routes walked", n)
	}
}

// YAML media types are accepted only on the two manifest routes, JSON anywhere.
func TestContentTypeAllowList(t *testing.T) {
	ok := func(method, path, ct string) bool {
		req := httptest.NewRequest(method, path, nil)
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		rec := httptest.NewRecorder()
		handlers.RequireJSONWrites(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })).ServeHTTP(rec, req)
		return rec.Code == 204
	}
	cases := []struct {
		method, path, ct string
		want             bool
	}{
		{"POST", "/api/scale", "application/json", true},
		{"POST", "/api/scale", "application/json; charset=utf-8", true},
		{"POST", "/api/scale", "application/x-yaml", false},
		{"POST", "/api/rollback", "text/plain", false},
		{"POST", "/api/resource", "application/x-yaml", true},
		{"POST", "/api/resource", "text/yaml", true},
		{"POST", "/api/resource", "text/plain", false},
		{"PUT", "/api/yaml", "application/yaml", true},
		{"PUT", "/api/ops/settings", "application/x-yaml", false},
		{"DELETE", "/api/resource", "", true},
		{"DELETE", "/api/resource", "text/plain", false},
		{"POST", "/api/scale", "", false},
		{"POST", "/api/scale", "garbage;;", false},
		{"GET", "/api/pods", "text/plain", true},
		{"POST", "/not-api", "text/plain", true},
	}
	for _, c := range cases {
		if got := ok(c.method, c.path, c.ct); got != c.want {
			t.Errorf("%s %s %q: allowed=%v, want %v", c.method, c.path, c.ct, got, c.want)
		}
	}
}
