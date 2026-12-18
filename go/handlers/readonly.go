package handlers

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/silasschroeder/licht/go/config"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

// ReadOnlyGuard rejects every mutating /api request with 403 when enabled.
// Mutating = any non-GET/HEAD/OPTIONS method, plus GET /api/pods/exec (a shell
// in a container). POST /api/ai/chat is allowed: it never touches the cluster
// (AI-proposed actions are executed by the UI through the write endpoints, which
// this guard blocks).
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

// readOnlyBlockedGET lists the GET routes that do mutate or open a shell. Any
// route in this set is blocked in read-only mode despite using GET.
var readOnlyBlockedGET = map[string]bool{"/api/pods/exec": true}

// IsWriteRoute reports whether (method, path) is blocked in read-only mode.
// Exported so the router test can assert that every registered route is
// classified.
func IsWriteRoute(method, path string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return readOnlyBlockedGET[path]
	}
	return path != "/api/ai/chat"
}

func isWrite(r *http.Request) bool { return IsWriteRoute(r.Method, r.URL.Path) }

// Capabilities tells the UI which features to offer. GET /api/capabilities
// Response: {readOnly, ai, aiModel, metrics}. metrics reflects whether
// metrics-server answers (cached for 30s).
func Capabilities(cfg *config.Config, metrics metricsv.Interface) http.HandlerFunc {
	var mu sync.Mutex
	var checked time.Time
	var avail bool
	probe := func(ctx context.Context) bool {
		mu.Lock()
		defer mu.Unlock()
		if !checked.IsZero() && time.Since(checked) < 30*time.Second {
			return avail
		}
		pctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		_, err := metrics.MetricsV1beta1().NodeMetricses().List(pctx, metav1.ListOptions{Limit: 1})
		avail = err == nil
		checked = time.Now()
		return avail
	}
	return func(w http.ResponseWriter, r *http.Request) {
		m := false
		if metrics != nil {
			m = probe(r.Context())
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"readOnly": cfg.ReadOnly,
			"ai":       aiReady(cfg),
			"aiModel":  cfg.AIModel,
			"metrics":  m,
		})
	}
}
