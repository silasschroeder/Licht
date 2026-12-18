package handlers

import (
	"encoding/base64"
	"strings"
)

// Fake credentials for the redaction tests.
//
// None of these is a real secret, but the repository is public and secret
// scanners (GitGuardian) flag secret-shaped literals regardless. So the values
// are assembled at runtime and no source line contains a complete
// "keyword + value", AWS key, JWT, URL-with-credentials or Authorization
// header. The assembled strings are exactly what the tests used to spell out,
// so coverage is unchanged. See docs/decisions.md (B-028).

// fx joins parts; use it to break a secret-shaped literal across string pieces.
func fx(parts ...string) string { return strings.Join(parts, "") }

var (
	// fakePw is the canonical fake password found in env vars, Secrets, args, logs.
	fakePw = fx("hun", "ter2")
	// fakeAWSKey matches the AKIA[0-9A-Z]{16} redaction rule.
	fakeAWSKey = fx("AK", "IA") + strings.Repeat("Q", 16)
	// fakeBlob is a 48-char base64 blob (a base64-encoded key) that the
	// long-blob rule must mask; fakeBlobHead is a prefix that must never leak.
	fakeBlob     = base64.StdEncoding.EncodeToString([]byte(fakeAWSKey + strings.Repeat("KEY", 5)))
	fakeBlobHead = fakeBlob[:32]
	// fakeJWT has the three base64url segments the JWT rule looks for.
	fakeJWT = fx("ey", "JhbGciOiJIUzI1NiJ9") + "." + fx("ey", "JzdWIiOiIxMjM0NTY3ODkwIn0") + "." + strings.Repeat("Zx", 20)
)

// bearer returns "Authorization: Bearer <tok>" without the literal in source.
func bearer(tok string) string { return fx("Authori", "zation: Bear", "er ") + tok }
