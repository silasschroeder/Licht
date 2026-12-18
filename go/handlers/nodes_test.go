package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func ptr[T any](v T) *T { return &v }

func nodePod(name, ns, node string, mod func(*corev1.Pod)) *corev1.Pod {
	p := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: ns,
			OwnerReferences: []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "rs", Controller: ptr(true)}},
		},
		Spec:   corev1.PodSpec{NodeName: node},
		Status: corev1.PodStatus{Phase: corev1.PodRunning},
	}
	if mod != nil {
		mod(p)
	}
	return p
}

func drainFixture() *fake.Clientset {
	return fake.NewSimpleClientset(
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "w1"}},
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "cp", Labels: map[string]string{"node-role.kubernetes.io/control-plane": ""}}},
		nodePod("app", "shop", "w1", func(p *corev1.Pod) {
			p.Spec.Volumes = []corev1.Volume{{Name: "scratch", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}}
		}),
		nodePod("app2", "shop", "w1", nil),
		nodePod("ds", "kube-system", "w1", func(p *corev1.Pod) { p.OwnerReferences[0].Kind = "DaemonSet" }),
		nodePod("static", "kube-system", "w1", func(p *corev1.Pod) {
			p.OwnerReferences = nil
			p.Annotations = map[string]string{mirrorPodAnn: "x"}
		}),
		nodePod("bare", "default", "w1", func(p *corev1.Pod) { p.OwnerReferences = nil }),
		nodePod("done", "default", "w1", func(p *corev1.Pod) { p.Status.Phase = corev1.PodSucceeded }),
		nodePod("elsewhere", "shop", "w2", nil),
	)
}

func post(h http.HandlerFunc, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	h(rec, req)
	return rec
}

func countActions(c *fake.Clientset, verb, resource, sub string) int {
	n := 0
	for _, a := range c.Actions() {
		if a.Matches(verb, resource) && a.GetSubresource() == sub {
			n++
		}
	}
	return n
}

func TestCordonAndUncordon(t *testing.T) {
	c := drainFixture()
	if rec := post(CordonNode(c), `{"name":"w1","cordon":true}`); rec.Code != 200 {
		t.Fatalf("cordon: %d %s", rec.Code, rec.Body)
	}
	n, _ := c.CoreV1().Nodes().Get(context.Background(), "w1", metav1.GetOptions{})
	if !n.Spec.Unschedulable {
		t.Fatal("node not cordoned")
	}
	if rec := post(CordonNode(c), `{"name":"w1","cordon":false}`); rec.Code != 200 {
		t.Fatalf("uncordon: %d", rec.Code)
	}
	n, _ = c.CoreV1().Nodes().Get(context.Background(), "w1", metav1.GetOptions{})
	if n.Spec.Unschedulable {
		t.Fatal("node still cordoned")
	}
}

func TestCordonDryRunSendsOnePatchAndValidatesInput(t *testing.T) {
	c := drainFixture()
	if rec := post(CordonNode(c), `{"name":"w1","cordon":true,"dryRun":true}`); rec.Code != 200 {
		t.Fatalf("dry-run: %d", rec.Code)
	}
	if got := countActions(c, "patch", "nodes", ""); got != 1 {
		t.Errorf("dry-run sent %d patches, want exactly the 1 server-side dry-run", got)
	}
	for body, want := range map[string]int{
		`{"name":"","cordon":true}`:         400,
		`{"name":"nope","cordon":true}`:     404,
		`{"name":"w1","cordon":true,"x":1}`: 400,
		`not json`:                          400,
	} {
		if rec := post(CordonNode(c), body); rec.Code != want {
			t.Errorf("%s: code=%d want %d", body, rec.Code, want)
		}
	}
}

func TestDrainDryRunPlansWithoutCordoning(t *testing.T) {
	c := drainFixture()
	rec := post(DrainNode(c), `{"name":"w1","dryRun":true}`)
	if rec.Code != 200 {
		t.Fatalf("code=%d %s", rec.Code, rec.Body)
	}
	var res DrainResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Cordoned || !res.DryRun {
		t.Errorf("dry-run must not cordon: %+v", res)
	}
	if len(res.Evict) != 2 {
		t.Fatalf("evict=%v, want app+app2", res.Evict)
	}
	for _, e := range res.Evict {
		if e.Status != "would-evict" {
			t.Errorf("status %q", e.Status)
		}
	}
	reasons := map[string]string{}
	for _, s := range res.Skipped {
		reasons[s.Name] = s.Message
	}
	for _, n := range []string{"ds", "static", "bare", "done"} {
		if reasons[n] == "" {
			t.Errorf("pod %s should be skipped, skipped=%v", n, res.Skipped)
		}
	}
	if len(res.Warnings) != 1 {
		t.Errorf("want one emptyDir warning, got %v", res.Warnings)
	}
	// Every eviction in a dry run carries DryRun=All.
	evictions := 0
	for _, a := range c.Actions() {
		if a.Matches("create", "pods") && a.GetSubresource() == "eviction" {
			evictions++
			ev := a.(k8stesting.CreateAction).GetObject().(*policyv1.Eviction)
			if ev.DeleteOptions == nil || len(ev.DeleteOptions.DryRun) != 1 || ev.DeleteOptions.DryRun[0] != metav1.DryRunAll {
				t.Errorf("eviction of %s is not a dry run", ev.Name)
			}
		}
	}
	if evictions != 2 {
		t.Errorf("evictions=%d want 2", evictions)
	}
}

func TestDrainEvictsAndReportsPDBBlocks(t *testing.T) {
	c := drainFixture()
	c.PrependReactor("create", "pods", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		ev := a.(k8stesting.CreateAction).GetObject().(*policyv1.Eviction)
		if ev.Name == "app2" {
			return true, nil, apierrors.NewTooManyRequests("pdb", 5)
		}
		return false, nil, nil
	})
	rec := post(DrainNode(c), `{"name":"w1","gracePeriodSeconds":5}`)
	if rec.Code != 200 {
		t.Fatalf("code=%d %s", rec.Code, rec.Body)
	}
	var res DrainResult
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if !res.Cordoned || res.Blocked != 1 {
		t.Errorf("cordoned=%v blocked=%d: %+v", res.Cordoned, res.Blocked, res)
	}
	status := map[string]string{}
	for _, e := range res.Evict {
		status[e.Name] = e.Status
	}
	if status["app"] != "evicted" || status["app2"] != "blocked" {
		t.Errorf("statuses: %v", status)
	}
	n, _ := c.CoreV1().Nodes().Get(context.Background(), "w1", metav1.GetOptions{})
	if !n.Spec.Unschedulable {
		t.Error("real drain must cordon the node")
	}
}

func TestDrainRefusals(t *testing.T) {
	c := drainFixture()
	for body, want := range map[string]int{
		`{"name":"cp"}`:                            400, // control plane
		`{"name":"missing"}`:                       404,
		`{"name":"w1","gracePeriodSeconds":-1}`:    400,
		`{"name":"w1","gracePeriodSeconds":99999}`: 400,
		`{}`: 400,
	} {
		if rec := post(DrainNode(c), body); rec.Code != want {
			t.Errorf("%s: code=%d want %d (%s)", body, rec.Code, want, rec.Body)
		}
	}
	if got := countActions(c, "create", "pods", "eviction"); got != 0 {
		t.Errorf("refused requests evicted %d pods", got)
	}
	_ = schema.GroupResource{}
}

// A cross-site form/text POST (no preflight) must not be able to cordon or drain.
func TestNodeWritesRequireJSONContentType(t *testing.T) {
	c := drainFixture()
	for _, h := range []http.HandlerFunc{CordonNode(c), DrainNode(c)} {
		for _, ct := range []string{"", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data"} {
			req := httptest.NewRequest("POST", "/", bytes.NewBufferString(`{"name":"w1","cordon":true}`))
			if ct != "" {
				req.Header.Set("Content-Type", ct)
			}
			rec := httptest.NewRecorder()
			h(rec, req)
			if rec.Code != http.StatusUnsupportedMediaType {
				t.Errorf("Content-Type %q: code=%d, want 415", ct, rec.Code)
			}
		}
	}
	if n := len(c.Actions()); n != 0 {
		t.Errorf("rejected requests touched the cluster (%d actions)", n)
	}
}

func TestNodeWritesRejectPathTraversalNames(t *testing.T) {
	c := drainFixture()
	for _, name := range []string{"../x", "a/b", "..", "a%2Fb"} {
		body := `{"name":"` + name + `","cordon":true}`
		if rr := post(CordonNode(c), body); rr.Code != http.StatusBadRequest {
			t.Errorf("cordon %q: got %d, want 400", name, rr.Code)
		}
		if rr := post(DrainNode(c), `{"name":"`+name+`"}`); rr.Code != http.StatusBadRequest {
			t.Errorf("drain %q: got %d, want 400", name, rr.Code)
		}
	}
}
