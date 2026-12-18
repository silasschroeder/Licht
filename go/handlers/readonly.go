package handlers

import (
	"net/http"
	"strings"
)

// ReadOnlyGuard rejects every mutating /api request with 403 when enabled.
// Mutating = any non-GET/HEAD/OPTIONS method, plus GET /api/pods/exec (a shell
// in a container). POST /api/ai/chat is allowed: it never touches the cluster.
func ReadOnlyGuard(enabled bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if !enabled {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") && isWrite(r) {
				writeError(w, http.StatusForbidden, "Licht is in read-only mode (READ_ONLY=true)")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isWrite(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return r.URL.Path == "/api/pods/exec"
	}
	return r.URL.Path != "/api/ai/chat"
}

// Capabilities tells the UI which features to offer. GET /api/capabilities
func Capabilities(readOnly bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"readOnly": readOnly})
	}
}
