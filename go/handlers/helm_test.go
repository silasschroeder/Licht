package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

// encodeRelease builds the exact payload Helm stores: base64(gzip(json)).
func encodeRelease(t *testing.T, name, ns string, rev int, status, chart, ver, app string, gz bool) []byte {
	t.Helper()
	rel := map[string]interface{}{
		"name": name, "namespace": ns, "version": rev,
		"info":     map[string]interface{}{"last_deployed": "2026-12-01T10:00:00Z", "status": status},
		"chart":    map[string]interface{}{"metadata": map[string]interface{}{"name": chart, "version": ver, "appVersion": app}},
		"manifest": "SECRET-MANIFEST",
		"config":   map[string]interface{}{"password": "hunter2"},
	}
	raw, _ := json.Marshal(rel)
	if gz {
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		zw.Write(raw)
		zw.Close()
		raw = buf.Bytes()
	}
	return []byte(base64.StdEncoding.EncodeToString(raw))
}

func helmSecret(t *testing.T, ns, name string, rev int, status string, data []byte) *corev1.Secret {
	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name: "sh.helm.release.v1." + name + ".v" + itoa(rev), Namespace: ns,
			Labels:            map[string]string{"owner": "helm", "name": name, "version": itoa(rev), "status": status},
			CreationTimestamp: metav1.NewTime(time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)),
		},
		Type: "helm.sh/release.v1",
		Data: map[string][]byte{"release": data},
	}
}

func itoa(i int) string { return strconv.Itoa(i) }

func TestFetchHelmReleases(t *testing.T) {
	c := fake.NewSimpleClientset(
		helmSecret(t, "web", "shop", 1, "superseded", encodeRelease(t, "shop", "web", 1, "superseded", "shop", "0.1.0", "1.0", true)),
		helmSecret(t, "web", "shop", 2, "deployed", encodeRelease(t, "shop", "web", 2, "deployed", "shop", "0.2.0", "1.1", true)),
		// uncompressed payload (Helm skips gzip for tiny releases in some versions)
		helmSecret(t, "ops", "mon", 1, "failed", encodeRelease(t, "mon", "ops", 1, "failed", "monitor", "3.4.5", "9", false)),
		// undecodable payload: falls back to labels
		helmSecret(t, "ops", "broken", 1, "deployed", []byte("%%%not-base64")),
		// non-helm secret and non-release helm-labelled secret must be ignored
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "other", Namespace: "ops", Labels: map[string]string{"owner": "helm"}}},
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "sh.helm.release.v1.nolabel.v1", Namespace: "ops"}},
	)
	got, err := FetchHelmReleases(context.Background(), c, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("want 3 releases (latest revision each), got %+v", got)
	}
	by := map[string]HelmRelease{}
	for _, r := range got {
		by[r.Namespace+"/"+r.Name] = r
	}
	shop := by["web/shop"]
	if shop.Revision != 2 || shop.Chart != "shop" || shop.Version != "0.2.0" || shop.AppVersion != "1.1" ||
		shop.Status != "deployed" || shop.Updated != "2026-12-01T10:00:00Z" {
		t.Errorf("shop: %+v", shop)
	}
	mon := by["ops/mon"]
	if mon.Chart != "monitor" || mon.Version != "3.4.5" || mon.Status != "failed" {
		t.Errorf("mon: %+v", mon)
	}
	br := by["ops/broken"]
	if br.Chart != "" || br.Status != "deployed" || br.Revision != 1 || br.Updated != "2026-12-02T00:00:00Z" {
		t.Errorf("broken fallback: %+v", br)
	}
	// namespace scoping
	ops, _ := FetchHelmReleases(context.Background(), c, "ops")
	if len(ops) != 2 {
		t.Errorf("ops: %+v", ops)
	}
}

func TestHelmHandlerNeverLeaksReleaseContent(t *testing.T) {
	c := fake.NewSimpleClientset(
		helmSecret(t, "web", "shop", 1, "deployed", encodeRelease(t, "shop", "web", 1, "deployed", "shop", "0.1.0", "1.0", true)),
	)
	rec := httptest.NewRecorder()
	ListHelmReleases(c).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/helm/releases", nil))
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, `"chart":"shop"`) {
		t.Fatalf("%d %s", rec.Code, body)
	}
	for _, leak := range []string{"hunter2", "SECRET-MANIFEST", "password", "manifest", "config"} {
		if strings.Contains(body, leak) {
			t.Errorf("response leaks %q: %s", leak, body)
		}
	}
}

func TestDecodeHelmReleaseErrors(t *testing.T) {
	if _, err := decodeHelmRelease([]byte("!!")); err == nil {
		t.Error("bad base64")
	}
	if _, err := decodeHelmRelease([]byte(base64.StdEncoding.EncodeToString([]byte("not json")))); err == nil {
		t.Error("bad json")
	}
	if _, err := decodeHelmRelease([]byte(base64.StdEncoding.EncodeToString([]byte{0x1f, 0x8b, 0x08, 0, 0}))); err == nil {
		t.Error("bad gzip")
	}
}
