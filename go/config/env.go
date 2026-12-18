package config

import (
	"os"
	"strconv"
	"strings"
)

type Config struct {
	APIPort  string
	LogLevel string

	// ReadOnly (READ_ONLY=true) rejects every mutating API call with 403.
	ReadOnly bool

	// AI assistant (optional; off unless AI_ENABLED=true and a base URL + model
	// are set). Any OpenAI-compatible endpoint works — cloud or local.
	AIEnabled   bool
	AIBaseURL   string // e.g. https://api.openai.com/v1
	AIModel     string
	AIAPIKey    string
	AIMaxTokens int
	// AIProvider: "" (OpenAI-compatible, default) or "mock" (canned, offline; used by tests).
	AIProvider string
	// AuditLog is the append-only JSONL file for AI-ops writes.
	AuditLog string
	// OpsVerbs caps the write verbs the AI-ops agent may use (OPS_VERBS,
	// comma-separated subset of patch,create,update,delete). nil = unset (no
	// extra cap; RBAC and settings still apply). Set but empty = no writes.
	OpsVerbs []string
}

func Load() (*Config, error) {
	return &Config{
		APIPort:     getEnvOrDefault("API_PORT", "8080"),
		LogLevel:    getEnvOrDefault("LOG_LEVEL", "info"),
		ReadOnly:    envBool("READ_ONLY"), // fail closed: accepts true/TRUE/1/t, not just "true"
		AIEnabled:   os.Getenv("AI_ENABLED") == "true",
		AIBaseURL:   getEnvOrDefault("AI_BASE_URL", ""),
		AIModel:     getEnvOrDefault("AI_MODEL", ""),
		AIAPIKey:    os.Getenv("AI_API_KEY"),
		AIMaxTokens: getEnvIntOrDefault("AI_MAX_TOKENS", 1024),
		AIProvider:  os.Getenv("AI_PROVIDER"),
		AuditLog:    getEnvOrDefault("AUDIT_LOG", "./licht-audit.jsonl"),
		OpsVerbs:    envList("OPS_VERBS"),
	}, nil
}

func getEnvOrDefault(key, defaultVal string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return defaultVal
}

func getEnvIntOrDefault(key string, defaultVal int) int {
	if val := os.Getenv(key); val != "" {
		if n, err := strconv.Atoi(val); err == nil {
			return n
		}
	}
	return defaultVal
}

// envBool parses a boolean env var with strconv.ParseBool (true, TRUE, 1, t...).
func envBool(key string) bool {
	b, err := strconv.ParseBool(os.Getenv(key))
	return err == nil && b
}

// envList parses a comma-separated env var. Unset returns nil; set (even to
// "") returns a non-nil, possibly empty slice of trimmed, lower-cased items.
func envList(key string) []string {
	v, ok := os.LookupEnv(key)
	if !ok {
		return nil
	}
	out := []string{}
	for _, item := range strings.Split(v, ",") {
		if item = strings.ToLower(strings.TrimSpace(item)); item != "" {
			out = append(out, item)
		}
	}
	return out
}
