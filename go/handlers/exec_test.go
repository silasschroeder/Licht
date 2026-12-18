package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestExecCommandDefault(t *testing.T) {
	if got := execCommand(""); len(got) != 1 || got[0] != "/bin/sh" {
		t.Errorf("execCommand(\"\") = %v, want [/bin/sh]", got)
	}
	if got := execCommand("ls -la"); len(got) != 2 || got[0] != "ls" || got[1] != "-la" {
		t.Errorf("execCommand(\"ls -la\") = %v, want [ls -la]", got)
	}
}

func TestSameOrigin(t *testing.T) {
	mk := func(host, origin, fwd string) *http.Request {
		r := httptest.NewRequest("GET", "http://"+host+"/api/pods/exec", nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if fwd != "" {
			r.Header.Set("X-Forwarded-Host", fwd)
		}
		return r
	}
	cases := []struct {
		name string
		r    *http.Request
		want bool
	}{
		{"no origin (non-browser)", mk("localhost:8080", "", ""), true},
		{"same origin", mk("localhost:8080", "http://localhost:8080", ""), true},
		{"case-insensitive host", mk("Licht.example.com", "https://licht.example.com", ""), true},
		{"other site", mk("localhost:8080", "https://evil.example", ""), false},
		{"other port", mk("localhost:8080", "http://localhost:9999", ""), false},
		{"null origin", mk("localhost:8080", "null", ""), false},
		{"forwarded host match", mk("licht.svc:8080", "https://licht.example.com", "licht.example.com"), true},
		{"forwarded host mismatch", mk("licht.svc:8080", "https://evil.example", "licht.example.com"), false},
	}
	for _, c := range cases {
		if got := sameOrigin(c.r); got != c.want {
			t.Errorf("%s: sameOrigin=%v, want %v", c.name, got, c.want)
		}
	}
}

// A cross-origin websocket handshake must be refused before any cluster call
// (nil client would panic if the handler got that far).
func TestExecRefusesCrossOrigin(t *testing.T) {
	h := ExecPod(nil, nil)
	req := httptest.NewRequest("GET", "http://localhost:8080/api/pods/exec?namespace=a&name=b", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	rec := httptest.NewRecorder()
	h(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("code=%d, want 403", rec.Code)
	}
}
