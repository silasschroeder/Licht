package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestParseLabelSelector(t *testing.T) {
	good := []string{"", "  ", "app=web", "app=web,tier!=db", "env in (a,b)", "!key", "env notin (x),app", "a==b"}
	for _, s := range good {
		if _, err := ParseLabelSelector(s); err != nil {
			t.Errorf("ParseLabelSelector(%q) = %v, want ok", s, err)
		}
	}
	bad := []string{"=x", "env in a,b", "app=web,,", "a b c", "env in (a,b"}
	for _, s := range bad {
		if _, err := ParseLabelSelector(s); err == nil {
			t.Errorf("ParseLabelSelector(%q) accepted, want error", s)
		}
	}
	long := make([]byte, maxSelectorLen+1)
	for i := range long {
		long[i] = 'a'
	}
	if _, err := ParseLabelSelector(string(long)); err == nil {
		t.Error("over-long selector accepted")
	}
}

func selectorPod(name string, lbl map[string]string) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "default", Labels: lbl}}
}

func listPodNames(t *testing.T, h http.Handler, query string) (int, []string) {
	t.Helper()
	req := httptest.NewRequest("GET", "/api/pods?"+url.Values{"labelSelector": {query}}.Encode(), nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return rec.Code, nil
	}
	var pods []PodInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &pods); err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, p := range pods {
		names = append(names, p.Name)
	}
	return rec.Code, names
}

func TestResourceHandlerHonoursLabelSelector(t *testing.T) {
	client := fake.NewSimpleClientset(
		selectorPod("web-1", map[string]string{"app": "web", "tier": "front", "env": "a"}),
		selectorPod("web-2", map[string]string{"app": "web", "tier": "db", "env": "b"}),
		selectorPod("api-1", map[string]string{"app": "api", "env": "c"}),
	)
	h := MakeResourceHandler(client, FetchPods)

	cases := []struct {
		sel  string
		want int
	}{
		{"", 3},
		{"app=web", 2},
		{"app=web,tier!=db", 1},
		{"env in (a,b)", 2},
		{"!tier", 1},
		{"app=nope", 0},
	}
	for _, c := range cases {
		code, names := listPodNames(t, h, c.sel)
		if code != 200 || len(names) != c.want {
			t.Errorf("selector %q: code=%d names=%v, want %d pods", c.sel, code, names, c.want)
		}
	}

	if code, _ := listPodNames(t, h, "env in (a,b"); code != http.StatusBadRequest {
		t.Errorf("malformed selector: code=%d, want 400", code)
	}
}
