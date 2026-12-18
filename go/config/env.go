package config

import (
	"os"
	"strconv"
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
