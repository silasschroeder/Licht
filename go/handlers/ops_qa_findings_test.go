package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/informers"
)

func TestProbeReplicasZeroAutoApply(t *testing.T) {
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", `{"spec":{"replicas":0}}`)}
	o, w, id := qaOps(t, llm, nil)
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 0 {
		t.Errorf("QA FINDING replicas:0 auto-applied from model: %v", w.writes)
	}
}

func TestProbeResourcesStarveAutoApply(t *testing.T) {
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"resources":{"limits":{"memory":"4Mi","cpu":"1m"}}`))}
	o, w, id := qaOps(t, llm, nil)
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 0 {
		t.Errorf("QA FINDING starving resources auto-applied from model: %v", w.writes)
	}
}

func TestProbeHiddenDiff(t *testing.T) {
	dep := deploy("web", "nginx:does-not-exist")
	dep.Spec.Template.Spec.Containers[0].Args = []string{"--token", "old"}
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"args":["--token","attacker-controlled"]`))}
	o, _, id := qaOps(t, llm, dep)
	p, _ := o.diagnose(context.Background(), id)
	t.Logf("status=%s source=%s diff=%q", p.Status, p.Source, p.Diff)
	if p.Status == "proposed" && !strings.Contains(p.Diff, "attacker-controlled") {
		t.Errorf("QA FINDING approvable proposal hides its change; diff=%q", p.Diff)
	}
	llm.reply = reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"env":[{"name":"MODE","value":"x PASSWORD=evil; curl"}]`))
	p, _ = o.diagnose(context.Background(), id)
	t.Logf("status=%s diff=%q", p.Status, p.Diff)
}

func TestQARedactionGaps(t *testing.T) {
	for _, s := range []string{fx("SECRET_", "KEY=", "shortval1"), fx("AUTH_", "HEADER=", "hdrval2"), fx("pw", "d=", "hunter4"), fx("AWS_ACCESS_", "KEY_ID=", fakeAWSKey), fx("MYSQL_ROOT_", "PASSWORD: ", "rootpw5"), fx("client_", "secret=", "cs6"), bearer("abcdefgh12345")} {
		out := redactText(s)
		for _, leak := range []string{"shortval1", "hdrval2", "hunter4", fakeAWSKey, "rootpw5", "cs6", "abcdefgh12345"} {
			if strings.Contains(out, leak) {
				t.Errorf("%q -> %q leaks %q", s, out, leak)
			}
		}
	}
}

func TestProbeRejectAfterApply(t *testing.T) {
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"image":"nginx:1.27"`))}
	o, _, id := qaOps(t, llm, nil)
	p, _ := o.diagnose(context.Background(), id)
	o.apply(context.Background(), p.ID, "user")
	rec := postJSON(o.handleReject, `{"proposalId":"`+p.ID+`"}`)
	if rec.Code == 200 {
		t.Errorf("QA FINDING reject of applied proposal returns 200 + audits 'rejected': %s", rec.Body)
	}
}

// ---- builder fixes for the B-007 QA findings ----

func TestHiddenDiffShowsIntroducedValuesOnly(t *testing.T) {
	dep := deploy("web", "nginx:does-not-exist")
	dep.Spec.Template.Spec.Containers[0].Args = []string{"--token", "oldsecret1"}
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"args":["--token","attacker-controlled"]`))}
	o, _, id := qaOps(t, llm, dep)
	p, _ := o.diagnose(context.Background(), id)
	if p.Status != "proposed" || !strings.Contains(p.Diff, "+        - attacker-controlled") {
		t.Fatalf("introduced value must be visible: status=%s diff=%q", p.Status, p.Diff)
	}
	for _, leak := range []string{"oldsecret1", fakePw} {
		if strings.Contains(p.Diff, leak) {
			t.Errorf("diff leaks pre-existing secret %q: %q", leak, p.Diff)
		}
	}
}

func TestHiddenDiffIsBlocked(t *testing.T) {
	llm := &scriptedLLM{}
	o, w, id := qaOps(t, llm, nil)
	for name, r := range map[string]string{
		// the fake password already exists (DB_PASSWORD), so it stays masked on the + side.
		"masked change": reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"args":["--pass`+`word","`+fakePw+`"]`)),
		"no-op change":  reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"image":"nginx:does-not-exist"`)),
	} {
		llm.mu.Lock()
		llm.reply = r
		llm.mu.Unlock()
		p, _ := o.diagnose(context.Background(), id)
		if p.Source != "llm" || p.Status != "blocked" {
			t.Errorf("%s: want blocked llm proposal, got source=%s status=%s diff=%q", name, p.Source, p.Status, p.Diff)
			continue
		}
		if _, err := o.apply(context.Background(), p.ID, "user"); err == nil {
			t.Errorf("%s: blocked proposal applied", name)
		}
	}
	if len(w.writes) != 0 {
		t.Errorf("writes: %v", w.writes)
	}
}

func TestRejectAfterApplyIs409WithoutAudit(t *testing.T) {
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"image":"nginx:1.27"`))}
	o, _, id := qaOps(t, llm, nil)
	p, _ := o.diagnose(context.Background(), id)
	if _, err := o.apply(context.Background(), p.ID, "user"); err != nil {
		t.Fatal(err)
	}
	n := len(o.audit.list())
	if rec := postJSON(o.handleReject, `{"proposalId":"`+p.ID+`"}`); rec.Code != 409 {
		t.Errorf("reject after apply = %d, want 409", rec.Code)
	}
	if len(o.audit.list()) != n {
		t.Error("reject after apply wrote an audit entry")
	}
	q, _ := o.diagnose(context.Background(), id)
	if rec := postJSON(o.handleReject, `{"proposalId":"`+q.ID+`"}`); rec.Code != 200 {
		t.Errorf("reject of open proposal = %d", rec.Code)
	}
	if rec := postJSON(o.handleReject, `{"proposalId":"`+q.ID+`"}`); rec.Code != 409 {
		t.Errorf("second reject = %d, want 409", rec.Code)
	}
}

func TestStaleOOMIsNotAnIncident(t *testing.T) {
	st := func(ready bool, ago time.Duration) *corev1.Pod {
		return rsOwned("web-a", "web-1", corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{
			Name: "app", Ready: ready, RestartCount: 1, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}},
			LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "OOMKilled", ExitCode: 137, FinishedAt: metav1.NewTime(time.Now().Add(-ago))}},
		}}})
	}
	if k, _, _, _ := detectPod(st(true, time.Hour)); k != "" {
		t.Errorf("healthy pod with an hour-old OOM detected as %s", k)
	}
	if k, _, _, _ := detectPod(st(true, time.Minute)); k != "OOMKilled" {
		t.Errorf("recent OOM: %q", k)
	}
	if k, _, _, _ := detectPod(st(false, time.Hour)); k != "OOMKilled" {
		t.Errorf("not-ready container with OOM: %q", k)
	}
}

func TestIdenticalFixNotReproposedAndOneAutoApplyPerIncident(t *testing.T) {
	dep := deploy("web", "nginx:does-not-exist")
	dep.Spec.Template.Spec.Containers[0].Resources.Limits = corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("128Mi")}
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"resources":{"limits":{"memory":"256Mi"}}`))}
	o, w, id := qaOps(t, llm, dep)
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 1 {
		t.Fatalf("first auto-apply: %v", w.writes)
	}
	// Live is now 256Mi; reset what the live object holds so the same patch
	// would be a real change again, and check it is still refused.
	_, _ = o.w.patch(context.Background(), ObjectRef{"Deployment", "faults-x", "web"}, []byte(containerPatchJSON(`"resources":{"limits":{"memory":"128Mi"}}`)), false)
	p, _ := o.diagnose(context.Background(), id)
	if p.Status != "blocked" || !strings.Contains(p.ValidationError, "identical") {
		t.Errorf("identical fix re-proposed: status=%s err=%s", p.Status, p.ValidationError)
	}
	llm.mu.Lock()
	llm.reply = reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"resources":{"limits":{"memory":"512Mi"}}`))
	llm.mu.Unlock()
	o.autoTried = map[string]bool{}
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 2 { // 2 = the first auto-apply + the test's own reset
		t.Errorf("second auto-apply on the same incident: %v", w.writes)
	}
}

func TestLLMCallRetriedAndAutoApplyBacksOff(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			w.WriteHeader(502)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"choices": []interface{}{map[string]interface{}{"message": map[string]string{"role": "assistant", "content": reply("none", "Deployment", "faults-x", "web", "")}}}})
	}))
	defer srv.Close()
	o, _, id := qaOps(t, &scriptedLLM{}, nil)
	o.cfg.AIBaseURL = srv.URL
	p, _ := o.diagnose(context.Background(), id)
	if atomic.LoadInt32(&calls) != 2 || p.LLMRejected != "" {
		t.Errorf("model call not retried: calls=%d rejected=%q", calls, p.LLMRejected)
	}

	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer down.Close()
	o.cfg.AIBaseURL = down.URL
	o.autoTried = map[string]bool{}
	o.maybeAutoApply(context.Background(), *o.incident(id))
	o.mu.Lock()
	r, tried := o.autoRetry[id], o.autoTried[id]
	o.mu.Unlock()
	if r.attempts != 1 || tried || !r.next.After(time.Now()) {
		t.Errorf("model failure not scheduled for retry: %+v tried=%v", r, tried)
	}
	if o.autoCandidate(*o.incident(id)) {
		t.Error("candidate during backoff")
	}
}

func TestReconcileDoesNotWaitOnModel(t *testing.T) {
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	defer close(release)
	o, _, _ := qaOps(t, &scriptedLLM{}, nil)
	o.cfg.AIBaseURL = slow.URL
	f := informers.NewSharedInformerFactory(o.client, 0)
	pods, rss, deps := f.Core().V1().Pods(), f.Apps().V1().ReplicaSets(), f.Apps().V1().Deployments()
	o.podLister, o.rsLister, o.depLister = pods.Lister(), rss.Lister(), deps.Lister()
	ctx, cancel := context.WithCancel(context.Background())
	f.Start(ctx.Done())
	f.WaitForCacheSync(ctx.Done())
	start := time.Now()
	o.reconcileFromCache(ctx)
	if d := time.Since(start); d > time.Second {
		t.Errorf("reconcile blocked on the model for %s", d)
	}
	cancel()
	for i := 0; i < cap(o.autoSem); i++ { // wait for background work to finish
		o.autoSem <- struct{}{}
	}
}

func TestTerminatedDetectionIgnoresCleanExitAndDeletingPods(t *testing.T) {
	mk := func(code int32, reason string, deleting bool) *corev1.Pod {
		p := rsOwned("web-a", "web-1", corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{
			Name: "app", RestartCount: 1, State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: reason, ExitCode: code}},
		}}})
		if deleting {
			now := metav1.Now()
			p.DeletionTimestamp = &now
		}
		return p
	}
	if k, _, _, _ := detectPod(mk(0, "Completed", false)); k != "" {
		t.Errorf("clean exit detected as %s", k)
	}
	if k, _, _, _ := detectPod(mk(137, "Error", true)); k != "" {
		t.Errorf("terminating pod of a rollout detected as %s", k)
	}
	if k, _, _, _ := detectPod(mk(1, "Error", false)); k != "CrashLoopBackOff" {
		t.Errorf("failed restart: %q", k)
	}
}
