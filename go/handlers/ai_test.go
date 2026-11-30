package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/silasschroeder/licht/go/config"
)

func TestParseAction(t *testing.T) {
	if parseAction("just an explanation, no action") != nil {
		t.Error("expected nil when no action block present")
	}
	if parseAction("```licht-action\n{not json}\n```") != nil {
		t.Error("expected nil for malformed JSON (must not panic)")
	}
	reply := "Here you go:\n```licht-action\n{\"op\":\"scale\",\"kind\":\"Deployment\",\"namespace\":\"default\",\"name\":\"web\",\"replicas\":3}\n```\n"
	a := parseAction(reply)
	if a == nil {
		t.Fatal("expected an action")
	}
	if a.Op != "scale" || a.Name != "web" || a.Replicas == nil || *a.Replicas != 3 {
		t.Errorf("parsed wrong: %+v", a)
	}
}

func TestAIStatusHidesKey(t *testing.T) {
	cfg := &config.Config{AIEnabled: true, AIBaseURL: "http://x/v1", AIModel: "m", AIAPIKey: "SECRET"}
	rec := httptest.NewRecorder()
	AIStatus(cfg)(rec, httptest.NewRequest("GET", "/api/ai/status", nil))

	body := rec.Body.String()
	if strings.Contains(body, "SECRET") {
		t.Fatal("status response leaked the API key")
	}
	var resp map[string]interface{}
	json.Unmarshal([]byte(body), &resp)
	if resp["enabled"] != true {
		t.Errorf("enabled = %v, want true", resp["enabled"])
	}
}

func TestAIChatDisabled(t *testing.T) {
	cfg := &config.Config{AIEnabled: false}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/ai/chat", strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
	AIChat(nil, cfg)(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503 when disabled", rec.Code)
	}
}
