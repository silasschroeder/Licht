package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// HelmRelease is the only shape that leaves the server for a Helm release:
// metadata fields only. The release manifest, values and notes inside the
// Secret are decoded to read these fields but are never returned.
type HelmRelease struct {
	Name       string `json:"name"`
	Namespace  string `json:"namespace"`
	Chart      string `json:"chart"`
	Version    string `json:"version"`    // chart version
	AppVersion string `json:"appVersion"` // chart appVersion
	Status     string `json:"status"`
	Revision   int    `json:"revision"`
	Updated    string `json:"updated"` // RFC3339 last deployed
}

// helmRelease mirrors just the parts of Helm's release JSON that we read.
// Unknown fields (manifest, config, hooks, ...) are skipped by the decoder.
type helmRelease struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Version   int    `json:"version"`
	Info      struct {
		LastDeployed string `json:"last_deployed"`
		Status       string `json:"status"`
	} `json:"info"`
	Chart struct {
		Metadata struct {
			Name       string `json:"name"`
			Version    string `json:"version"`
			AppVersion string `json:"appVersion"`
		} `json:"metadata"`
	} `json:"chart"`
}

// maxHelmRelease bounds the decompressed size of one release (zip-bomb guard).
const maxHelmRelease = 64 << 20

// decodeHelmRelease decodes the "release" value of a Helm v3 release Secret
// (client-go has already removed the Secret API's base64 layer): base64, then
// gzip when the 1f8b08 magic is present, then JSON.
func decodeHelmRelease(data []byte) (*helmRelease, error) {
	raw, err := base64.StdEncoding.DecodeString(string(bytes.TrimSpace(data)))
	if err != nil {
		return nil, fmt.Errorf("base64: %w", err)
	}
	if len(raw) > 3 && raw[0] == 0x1f && raw[1] == 0x8b && raw[2] == 0x08 {
		zr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, fmt.Errorf("gzip: %w", err)
		}
		defer zr.Close()
		raw, err = io.ReadAll(io.LimitReader(zr, maxHelmRelease))
		if err != nil {
			return nil, fmt.Errorf("gunzip: %w", err)
		}
	}
	var rel helmRelease
	if err := json.Unmarshal(raw, &rel); err != nil {
		return nil, fmt.Errorf("json: %w", err)
	}
	return &rel, nil
}

// FetchHelmReleases lists the latest revision of every Helm v3 release
// (Secrets labelled owner=helm named sh.helm.release.v1.<name>.v<rev>).
// namespace "" = all namespaces. Releases whose Secret cannot be decoded are
// still listed using the Secret's labels (name, status, version).
func FetchHelmReleases(ctx context.Context, client kubernetes.Interface, namespace string) ([]HelmRelease, error) {
	list, err := client.CoreV1().Secrets(namespace).List(ctx, metav1.ListOptions{LabelSelector: "owner=helm"})
	if err != nil {
		return nil, err
	}
	type key struct{ ns, name string }
	type cand struct {
		rev    int
		secret int // index into list.Items
	}
	latest := map[key]cand{}
	for i := range list.Items {
		s := &list.Items[i]
		if !strings.HasPrefix(s.Name, "sh.helm.release.v1.") {
			continue
		}
		name := s.Labels["name"]
		rev, _ := strconv.Atoi(s.Labels["version"])
		if name == "" || rev == 0 {
			// sh.helm.release.v1.<name>.v<rev>
			rest := strings.TrimPrefix(s.Name, "sh.helm.release.v1.")
			if i := strings.LastIndex(rest, ".v"); i > 0 {
				if name == "" {
					name = rest[:i]
				}
				if rev == 0 {
					rev, _ = strconv.Atoi(rest[i+2:])
				}
			}
		}
		if name == "" {
			continue
		}
		k := key{s.Namespace, name}
		if c, ok := latest[k]; !ok || rev > c.rev {
			latest[k] = cand{rev: rev, secret: i}
		}
	}

	out := make([]HelmRelease, 0, len(latest))
	for k, c := range latest {
		s := &list.Items[c.secret]
		rel := HelmRelease{
			Name: k.name, Namespace: k.ns, Revision: c.rev,
			Status: s.Labels["status"],
		}
		if d, err := decodeHelmRelease(s.Data["release"]); err == nil {
			rel.Chart = d.Chart.Metadata.Name
			rel.Version = d.Chart.Metadata.Version
			rel.AppVersion = d.Chart.Metadata.AppVersion
			rel.Updated = d.Info.LastDeployed
			if d.Info.Status != "" {
				rel.Status = d.Info.Status
			}
			if d.Version != 0 {
				rel.Revision = d.Version
			}
		}
		if rel.Updated == "" {
			rel.Updated = s.CreationTimestamp.UTC().Format("2006-01-02T15:04:05Z")
		}
		out = append(out, rel)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// ListHelmReleases handles GET /api/helm/releases?namespace=
func ListHelmReleases(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		out, err := FetchHelmReleases(r.Context(), client, strings.TrimSpace(r.URL.Query().Get("namespace")))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}
