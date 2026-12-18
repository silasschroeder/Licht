package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	authv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// allowSSAR makes the fake clientset answer every SelfSubjectAccessReview
// with allowed (the fake's default echoes the request, i.e. denied).
func allowSSAR(c *fake.Clientset) {
	c.PrependReactor("create", "selfsubjectaccessreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		r := a.(k8stesting.CreateAction).GetObject().(*authv1.SelfSubjectAccessReview).DeepCopy()
		r.Status.Allowed = true
		return true, r, nil
	})
}

// ssarRecorder answers SSARs per "verb resource ns" and records each request.
type ssarRecorder struct {
	mu    sync.Mutex
	allow map[string]bool
	fail  bool
	calls []string
}

func (s *ssarRecorder) install(c *fake.Clientset) {
	c.PrependReactor("create", "selfsubjectaccessreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		r := a.(k8stesting.CreateAction).GetObject().(*authv1.SelfSubjectAccessReview).DeepCopy()
		ra := r.Spec.ResourceAttributes
		key := ra.Verb + " " + ra.Resource + "." + ra.Group + " " + ra.Namespace
		s.mu.Lock()
		defer s.mu.Unlock()
		s.calls = append(s.calls, key)
		if s.fail {
			return true, nil, errors.New("apiserver unavailable")
		}
		r.Status.Allowed = s.allow[key]
		if !r.Status.Allowed {
			r.Status.Reason = "no RBAC policy matched"
		}
		return true, r, nil
	})
}

func (s *ssarRecorder) n() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.calls)
}

func TestSSARCacheAllowedDeniedCachedAndFailClosed(t *testing.T) {
	ctx := context.Background()
	c := fake.NewSimpleClientset()
	rec := &ssarRecorder{allow: map[string]bool{"patch deployments.apps faults-x": true}}
	rec.install(c)
	now := time.Unix(1000, 0)
	cache := newSSARCache(c)
	cache.now = func() time.Time { return now }
	dep := opsKinds["deployment"]

	if ok, _ := cache.allowed(ctx, "patch", dep, "faults-x"); !ok {
		t.Fatal("allowed SSAR reported denied")
	}
	if ok, reason := cache.allowed(ctx, "delete", dep, "faults-x"); ok || !strings.Contains(reason, "no RBAC policy") {
		t.Fatalf("denied SSAR: ok=%v reason=%q", ok, reason)
	}
	if ok, _ := cache.allowed(ctx, "patch", dep, "other"); ok {
		t.Fatal("namespace is not part of the check")
	}
	if rec.n() != 3 {
		t.Fatalf("calls = %v", rec.calls)
	}
	// Cached within the TTL, re-asked after it.
	cache.allowed(ctx, "patch", dep, "faults-x")
	cache.allowed(ctx, "delete", dep, "faults-x")
	if rec.n() != 3 {
		t.Fatalf("cache miss within TTL: %v", rec.calls)
	}
	now = now.Add(rbacCacheTTL + time.Second)
	cache.allowed(ctx, "patch", dep, "faults-x")
	if rec.n() != 4 {
		t.Fatalf("not re-checked after TTL: %v", rec.calls)
	}
	// A failing review is denied and not cached.
	rec.fail = true
	if ok, reason := cache.allowed(ctx, "create", opsKinds["configmap"], "faults-x"); ok || !strings.Contains(reason, "access review failed") {
		t.Fatalf("failed SSAR must deny: ok=%v reason=%q", ok, reason)
	}
	rec.fail = false
	rec.allow["create configmaps. faults-x"] = true
	if ok, _ := cache.allowed(ctx, "create", opsKinds["configmap"], "faults-x"); !ok {
		t.Fatal("failure was cached")
	}
	// No client: deny.
	if ok, _ := newSSARCache(nil).allowed(ctx, "patch", dep, "faults-x"); ok {
		t.Fatal("nil client must deny")
	}
}

// flipReviewer allows the first `allowFirst` checks, then denies (RBAC revoked
// between proposal and write). allowFirst < 0 = always allow.
type flipReviewer struct {
	allowFirst int
	calls      int
}

func (f *flipReviewer) allowed(context.Context, string, schema.GroupVersionResource, string) (bool, string) {
	f.calls++
	if f.allowFirst < 0 || f.calls <= f.allowFirst {
		return true, ""
	}
	return false, "revoked"
}

// setupOOMIncident: a deployment OOMing at 128Mi; the mock model proposes a
// bounded memory increase that auto-apply accepts when everything allows it.
func setupOOMIncident(t *testing.T) (*Ops, *memWriter, string) {
	d := deploy("web", "nginx:1")
	d.Spec.Template.Spec.Containers[0].Resources.Limits = corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("128Mi")}
	oom := corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: "app", RestartCount: 3,
		LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "OOMKilled", ExitCode: 137}}}}}
	pod := rsOwned("web-a", "web-1", oom)
	o, w := newTestOps(t, "mock", d, rs("web-1", "web"), pod)
	cur := detectIncidents([]*corev1.Pod{pod}, []*appsv1.ReplicaSet{rs("web-1", "web")}, nil)
	o.reconcile(cur)
	o.settings.AutoApplyNamespaces = []string{"faults-x"}
	for id := range cur {
		return o, w, id
	}
	t.Fatal("no incident")
	return nil, nil, ""
}

func TestRBACDeniedBlocksApproveAndAutoApply(t *testing.T) {
	cases := []struct {
		name       string
		allowFirst int      // flipReviewer: checks allowed before RBAC denies
		opsVerbs   []string // nil = unset
		readOnly   bool
		wantWrite  bool
	}{
		{name: "allowed", allowFirst: -1, wantWrite: true},
		{name: "rbac denied", allowFirst: 0},
		{name: "rbac revoked after proposal", allowFirst: 1},
		{name: "verb not in ops.verbs", allowFirst: -1, opsVerbs: []string{"create", "update"}},
		{name: "ops.verbs empty", allowFirst: -1, opsVerbs: []string{}},
		{name: "read-only", allowFirst: -1, readOnly: true},
	}
	for _, tc := range cases {
		for _, path := range []string{"approve", "auto"} {
			t.Run(tc.name+"/"+path, func(t *testing.T) {
				ctx := context.Background()
				o, w, id := setupOOMIncident(t)
				o.access = &flipReviewer{allowFirst: tc.allowFirst}
				o.cfg.OpsVerbs, o.cfg.ReadOnly = tc.opsVerbs, tc.readOnly

				if path == "auto" {
					o.maybeAutoApply(ctx, *o.incident(id))
				} else {
					rec := postJSON(o.handleDiagnose, `{"incidentId":"`+id+`"}`)
					var p Proposal
					_ = json.Unmarshal(rec.Body.Bytes(), &p)
					denied := p.Status == "blocked" && p.RBACDenied && strings.Contains(p.ValidationError, "not permitted by RBAC")
					if blockedAtDiagnose := !tc.wantWrite && tc.allowFirst != 1; blockedAtDiagnose != denied {
						t.Fatalf("diagnose: want blocked=%v, got %+v", blockedAtDiagnose, p)
					}
					rec = postJSON(o.handleApply, `{"proposalId":"`+p.ID+`"}`)
					if tc.wantWrite != (rec.Code == 200) {
						t.Fatalf("approve: %d %s", rec.Code, rec.Body)
					}
					if tc.allowFirst == 1 && (rec.Code != 403 || !strings.Contains(rec.Body.String(), "not permitted by RBAC")) {
						t.Fatalf("revoked approve: %d %s", rec.Code, rec.Body)
					}
				}
				if got := len(w.writes) > 0; got != tc.wantWrite {
					t.Fatalf("writes=%v, want write=%v", w.writes, tc.wantWrite)
				}
				if tc.allowFirst == 1 && path == "auto" {
					if e := o.audit.list(); len(e) == 0 || e[0].Actor != "agent-auto" || !strings.Contains(e[0].Error, "not permitted by RBAC") {
						t.Fatalf("revoked auto-apply not audited as RBAC failure: %+v", e)
					}
				}
			})
		}
	}
}

func TestRBACChecksExactVerbResourceNamespace(t *testing.T) {
	o, _, id := setupOOMIncident(t)
	rec := &ssarRecorder{allow: map[string]bool{}}
	c := fake.NewSimpleClientset()
	rec.install(c)
	o.access = newSSARCache(c)
	p, err := o.diagnose(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if p.Status != "blocked" || !p.RBACDenied {
		t.Fatalf("proposal not blocked: %+v", p)
	}
	if len(rec.calls) != 1 || rec.calls[0] != "patch deployments.apps faults-x" {
		t.Fatalf("SSAR calls = %v", rec.calls)
	}
	// Restore: update for a pre-change snapshot, delete for an undo of a create.
	if v := agentVerb(&Proposal{Action: "restore", restore: map[string]interface{}{}}); v != "update" {
		t.Errorf("restore verb = %s", v)
	}
	if v := agentVerb(&Proposal{Action: "restore"}); v != "delete" {
		t.Errorf("restore-of-create verb = %s", v)
	}
}

func TestSettingsExposeEffectivePermissions(t *testing.T) {
	o, _, _ := setupOOMIncident(t)
	rec := &ssarRecorder{allow: map[string]bool{"patch deployments.apps ": true, "update deployments.apps ": true}}
	c := fake.NewSimpleClientset()
	rec.install(c)
	o.access = newSSARCache(c)
	o.cfg.OpsVerbs = []string{"patch", "update", "delete"}
	o.settings.EnabledActions = []string{"patch", "create"}

	w := httptest.NewRecorder()
	o.handleGetSettings(w, httptest.NewRequest("GET", "/", nil))
	var v struct {
		EnabledActions []string          `json:"enabledActions"`
		VerbCeiling    []string          `json:"verbCeiling"`
		Permissions    []AgentPermission `json:"permissions"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if len(v.EnabledActions) != 2 || strings.Join(v.VerbCeiling, ",") != "patch,update,delete" {
		t.Fatalf("settings view: %s", w.Body)
	}
	got := map[string]AgentPermission{}
	for _, p := range v.Permissions {
		got[p.Action+"/"+p.Kind] = p
	}
	check := func(key string, effective bool, reason string) {
		t.Helper()
		p := got[key]
		if p.Effective != effective || !strings.Contains(p.Reason, reason) {
			t.Errorf("%s: %+v", key, p)
		}
	}
	check("patch/deployment", true, "")
	check("patch/statefulset", false, "not permitted by RBAC")
	check("create/configmap", false, "not in ops.verbs")
	check("delete/pod", false, "not permitted by RBAC")
	check("restore/deployment", true, "")
	// Verbs outside the ceiling are never sent to the API server.
	for _, call := range rec.calls {
		if strings.HasPrefix(call, "create ") {
			t.Errorf("SSAR sent for a verb outside ops.verbs: %s", call)
		}
	}
	o.cfg.ReadOnly = true
	w = httptest.NewRecorder()
	o.handleGetSettings(w, httptest.NewRequest("GET", "/", nil))
	_ = json.Unmarshal(w.Body.Bytes(), &v)
	for _, p := range v.Permissions {
		if p.Effective || p.Granted {
			t.Errorf("read-only must grant nothing: %+v", p)
		}
	}
}
