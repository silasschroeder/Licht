package handlers

import (
	"mime"
	"net/http"
	"net/url"
	"strings"
)

// RequireJSONWrites is the CSRF guard for every mutating /api route.
//
// A cross-site page can send a POST with Content-Type text/plain,
// application/x-www-form-urlencoded or multipart/form-data without a CORS
// preflight, so without this check any web page the operator visits could scale,
// restart, roll back or create objects through an exposed Licht. Any other
// content type (application/json, YAML) forces a preflight, which the server
// never approves, so requiring one closes the hole.
//
// Rules for non-GET/HEAD/OPTIONS requests under /api/:
//   - POST/PUT/PATCH must carry application/json; POST /api/resource and
//     PUT /api/yaml (manifest bodies) may also carry a YAML media type.
//   - DELETE has no body (the UI sends none) and is always preflighted
//     cross-origin, so a missing Content-Type is fine, but a simple type
//     (text/plain, form, multipart) is still refused.
//
// Violations get 415 before the handler runs.
func RequireJSONWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") && isMutatingMethod(r.Method) && !contentTypeAllowed(r) {
			writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isMutatingMethod(m string) bool {
	switch m {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	return true
}

func contentTypeAllowed(r *http.Request) bool {
	raw := r.Header.Get("Content-Type")
	if raw == "" {
		return r.Method == http.MethodDelete
	}
	mt, _, err := mime.ParseMediaType(raw)
	if err != nil {
		return false
	}
	if mt == "application/json" {
		return true
	}
	manifestRoute := (r.Method == http.MethodPost && r.URL.Path == "/api/resource") ||
		(r.Method == http.MethodPut && r.URL.Path == "/api/yaml")
	if manifestRoute {
		switch mt {
		case "application/x-yaml", "application/yaml", "text/yaml", "text/x-yaml":
			return true
		}
	}
	return false
}

// sameOrigin reports whether a browser-sent Origin header matches the host the
// request was addressed to. Requests without an Origin header (curl, kubectl
// port-forward tooling, non-browser clients) are allowed: CSRF and cross-site
// WebSocket hijacking need a browser, and browsers always send Origin on
// WebSocket handshakes. X-Forwarded-Host is honoured for reverse proxies that
// rewrite Host; a cross-site page cannot set that header.
func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if fh := r.Header.Get("X-Forwarded-Host"); fh != "" && strings.EqualFold(u.Host, strings.TrimSpace(strings.Split(fh, ",")[0])) {
		return true
	}
	return false
}
