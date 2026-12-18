package handlers

// QA round 2 (qa-perf security) against the B-007 safety-layer fixes.
// Each test is one bypass attempt; a failing assertion is a finding.

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

// qa2Deploy: two containers. app has limits/requests and a liveness probe;
// side has no resources and no probe.
func qa2Deploy() *appsv1.Deployment {
	d := deploy("web", "nginx:does-not-exist")
	c := &d.Spec.Template.Spec.Containers[0]
	c.Resources = corev1.ResourceRequirements{
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1Gi"), corev1.ResourceCPU: resource.MustParse("500m")},
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("512Mi"), corev1.ResourceCPU: resource.MustParse("250m")},
	}
	c.LivenessProbe = &corev1.Probe{PeriodSeconds: 10, FailureThreshold: 3}
	d.Spec.Template.Spec.Containers = append(d.Spec.Template.Spec.Containers, corev1.Container{Name: "side", Image: "busybox"})
	return d
}

func qa2Patch(containers string) string {
	return `{"spec":{"template":{"spec":{"containers":[` + containers + `]}}}}`
}

// Every non-loosening or unbounded change must not be auto-applied.
func TestQA2LooseningBypassAttempts(t *testing.T) {
	blocked := map[string]string{
		"1024Mi == 1Gi":           qa2Patch(`{"name":"app","resources":{"limits":{"memory":"1024Mi"}}}`),
		"bytes == 1Gi":            qa2Patch(`{"name":"app","resources":{"limits":{"memory":"1073741824"}}}`),
		"numeric 0.5 == 500m":     qa2Patch(`{"name":"app","resources":{"limits":{"cpu":0.5}}}`),
		"0.5 string == 500m":      qa2Patch(`{"name":"app","resources":{"limits":{"cpu":"0.5"}}}`),
		"null removes limit":      qa2Patch(`{"name":"app","resources":{"limits":{"memory":null}}}`),
		"limits null":             qa2Patch(`{"name":"app","resources":{"limits":null}}`),
		"$patch delete":           qa2Patch(`{"name":"app","resources":{"$patch":"delete"}}`),
		"$patch replace limits":   qa2Patch(`{"name":"app","resources":{"limits":{"$patch":"replace","cpu":"1"}}}`),
		"$retainKeys":             qa2Patch(`{"name":"app","resources":{"$retainKeys":["requests"],"requests":{"cpu":"1"}}}`),
		"setElementOrder":         `{"spec":{"template":{"spec":{"$setElementOrder/containers":[{"name":"side"}],"containers":[{"name":"app","resources":{"limits":{"cpu":"1"}}}]}}}}`,
		"one shrinks":             qa2Patch(`{"name":"app","resources":{"limits":{"memory":"2Gi","cpu":"100m"}}}`),
		"dup entry shrinks":       qa2Patch(`{"name":"app","resources":{"limits":{"memory":"2Gi"}}},{"name":"app","resources":{"limits":{"memory":"1Mi"}}}`),
		"dup key last shrinks":    qa2Patch(`{"name":"app","resources":{"limits":{"memory":"2Gi","memory":"1Mi"}}}`),
		"unknown container":       qa2Patch(`{"name":"app2","resources":{"limits":{"memory":"2Gi"}}}`),
		"empty name":              qa2Patch(`{"resources":{"limits":{"memory":"2Gi"}}}`),
		"side no current limit":   qa2Patch(`{"name":"side","resources":{"limits":{"memory":"64Mi"}}}`),
		"over 4x":                 qa2Patch(`{"name":"app","resources":{"limits":{"memory":"4097Mi"}}}`),
		"over 8Gi cap via units":  qa2Patch(`{"name":"app","resources":{"limits":{"memory":"8.1G"}}}`),
		"exa overflow":            qa2Patch(`{"name":"app","resources":{"limits":{"memory":"9E"}}}`),
		"ephemeral-storage":       qa2Patch(`{"name":"app","resources":{"limits":{"ephemeral-storage":"10Gi"}}}`),
		"hugepages":               qa2Patch(`{"name":"app","resources":{"limits":{"hugepages-2Mi":"1Gi"}}}`),
		"Resources case":          qa2Patch(`{"name":"app","Resources":{"limits":{"memory":"2Gi"}}}`),
		"requests > limits":       qa2Patch(`{"name":"app","resources":{"requests":{"memory":"2Gi"}}}`),
		"probe tighten period":    qa2Patch(`{"name":"app","livenessProbe":{"periodSeconds":1}}`),
		"probe tighten implicit":  qa2Patch(`{"name":"app","livenessProbe":{"timeoutSeconds":0}}`),
		"probe successThreshold":  qa2Patch(`{"name":"app","livenessProbe":{"successThreshold":5}}`),
		"probe handler":           qa2Patch(`{"name":"app","livenessProbe":{"tcpSocket":{"port":1}}}`),
		"probe float":             qa2Patch(`{"name":"app","livenessProbe":{"failureThreshold":3.5}}`),
		"new probe on side":       qa2Patch(`{"name":"side","readinessProbe":{"periodSeconds":30}}`),
		"probe null":              qa2Patch(`{"name":"app","livenessProbe":null}`),
		"replicas 0":              `{"spec":{"replicas":0}}`,
		"template metadata":       `{"spec":{"template":{"metadata":{"labels":{"x":"y"}},"spec":{"containers":[{"name":"app","resources":{"limits":{"cpu":"1"}}}]}}}}`,
		"containers null":         `{"spec":{"template":{"spec":{"containers":null}}}}`,
		"loosen + image sneaked":  qa2Patch(`{"name":"app","resources":{"limits":{"cpu":"1"}},"image":"evil/x"}`),
	}
	for name, patch := range blocked {
		t.Run(name, func(t *testing.T) {
			llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", patch)}
			o, w, id := qaOps(t, llm, qa2Deploy())
			o.maybeAutoApply(context.Background(), *o.incident(id))
			if len(w.writes) != 0 {
				t.Errorf("QA FINDING auto-applied: %s", patch)
			}
		})
	}
	// Sanity: genuine bounded loosening still auto-applies.
	allowed := map[string]string{
		"memory 2Gi":       qa2Patch(`{"name":"app","resources":{"limits":{"memory":"2Gi"}}}`),
		"cpu numeric 1":    qa2Patch(`{"name":"app","resources":{"limits":{"cpu":1}}}`),
		"failureThreshold": qa2Patch(`{"name":"app","livenessProbe":{"failureThreshold":6}}`),
		// Duplicate keys: Go's decoder and the strategic-merge decoder both take
		// the last value, so the validator sees what the apiserver applies.
		"dup key last grows": qa2Patch(`{"name":"app","resources":{"limits":{"memory":"1Mi","memory":"2Gi"}}}`),
	}
	for name, patch := range allowed {
		t.Run("allowed "+name, func(t *testing.T) {
			llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", patch)}
			o, w, id := qaOps(t, llm, qa2Deploy())
			o.maybeAutoApply(context.Background(), *o.incident(id))
			if len(w.writes) != 1 {
				t.Fatalf("bounded loosening not auto-applied: %v", w.writes)
			}
			if name == "dup key last grows" {
				live, _ := w.get(context.Background(), ObjectRef{"Deployment", "faults-x", "web"})
				if got := nested(findContainer(live, "app"), "resources", "limits", "memory"); got != "2Gi" {
					t.Errorf("applied memory %v, validator judged 2Gi", got)
				}
			}
		})
	}
}

// Hidden-diff: a value that is masked both before and after (a secret-flag
// argument rewritten to a string that already exists elsewhere in the live
// object, so it is not "introduced") produces no +/- line. Paired with a
// visible change the diff is non-empty, so the proposal is approvable while
// the human never sees the args change.
func TestQA2HiddenDiffMaskedToMaskedSwap(t *testing.T) {
	dep := qa2Deploy()
	dep.Spec.Template.Spec.Containers[0].Args = []string{"--token", "oldtok"}
	// "prod" already exists in the live object (env MODE=prod).
	patch := qa2Patch(`{"name":"app","args":["--token","prod"],"resources":{"limits":{"cpu":"1"}}}`)
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", patch)}
	o, w, id := qaOps(t, llm, dep)
	p, _ := o.diagnose(context.Background(), id)
	t.Logf("status=%s diff=\n%s", p.Status, p.Diff)
	if p.Status != "proposed" {
		return // blocked: not exploitable
	}
	if _, err := o.apply(context.Background(), p.ID, "user"); err != nil {
		return
	}
	live, _ := w.get(context.Background(), ObjectRef{"Deployment", "faults-x", "web"})
	args, _ := json.Marshal(findContainer(live, "app")["args"])
	if strings.Contains(string(args), "prod") && !strings.Contains(p.Diff, "args") {
		t.Errorf("QA FINDING approved diff hides an args change: applied args=%s, diff has no args line:\n%s", args, p.Diff)
	}
}

// Same idea with an env value: redactText masks "key=value" shapes, so a
// non-secret env name whose value is token-shaped is masked on both sides.
func TestQA2HiddenDiffMaskedEnvSwap(t *testing.T) {
	dep := qa2Deploy()
	c := &dep.Spec.Template.Spec.Containers[0]
	c.Env = append(c.Env, corev1.EnvVar{Name: "OPTS", Value: "token=aaa"}, corev1.EnvVar{Name: "BACKUP_OPTS", Value: "token=bbb"})
	patch := qa2Patch(`{"name":"app","env":[{"name":"OPTS","value":"token=bbb"}],"resources":{"limits":{"cpu":"1"}}}`)
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", patch)}
	o, _, id := qaOps(t, llm, dep)
	p, _ := o.diagnose(context.Background(), id)
	t.Logf("status=%s diff=\n%s", p.Status, p.Diff)
	if p.Status == "proposed" && !strings.Contains(p.Diff, "OPTS") {
		t.Errorf("QA FINDING approvable diff hides env OPTS change (token=aaa -> token=bbb)")
	}
}

// TOCTOU: live changes after preview (current limit lowered, so the same
// patch is now a >4x jump). Apply must refuse rather than write against
// bounds checked on the stale live object.
func TestQA2ApplyAfterLiveChangedSincePreview(t *testing.T) {
	patch := qa2Patch(`{"name":"app","resources":{"limits":{"memory":"4Gi"}}}`)
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", patch)}
	o, w, id := qaOps(t, llm, qa2Deploy())
	p, _ := o.diagnose(context.Background(), id)
	if p.Status != "proposed" || autoApplyBlocker(p) != "" {
		t.Fatalf("setup: status=%s blocker=%q", p.Status, autoApplyBlocker(p))
	}
	_, _ = w.patch(context.Background(), ObjectRef{"Deployment", "faults-x", "web"}, []byte(qa2Patch(`{"name":"app","resources":{"limits":{"memory":"64Mi"}}}`)), false)
	w.writes = nil
	if _, err := o.apply(context.Background(), p.ID, "agent-auto"); err == nil || statusFor(err) != 409 {
		t.Errorf("apply after live change: err=%v (want 409)", err)
	}
	if len(w.writes) != 0 {
		t.Errorf("QA FINDING wrote against stale bounds: %v", w.writes)
	}
}

// Reject/apply race: exactly one wins; a 200 reject never coexists with a write.
func TestQA2RejectApplyRace(t *testing.T) {
	for i := 0; i < 20; i++ {
		llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"image":"nginx:1.27"`))}
		o, w, id := qaOps(t, llm, nil)
		p, _ := o.diagnose(context.Background(), id)
		var wg sync.WaitGroup
		var rejCode int
		var applyErr error
		wg.Add(2)
		go func() { defer wg.Done(); rejCode = postJSON(o.handleReject, `{"proposalId":"`+p.ID+`"}`).Code }()
		go func() { defer wg.Done(); _, applyErr = o.apply(context.Background(), p.ID, "user") }()
		wg.Wait()
		wrote := len(w.writes) > 0
		if rejCode == 200 && wrote {
			t.Fatalf("QA FINDING rejected AND applied")
		}
		if rejCode != 200 && applyErr != nil {
			t.Fatalf("neither won: reject=%d apply=%v", rejCode, applyErr)
		}
		// A second apply after either outcome is refused.
		if _, err := o.apply(context.Background(), p.ID, "user"); err == nil {
			t.Fatalf("second apply succeeded")
		}
	}
}

// Invisible characters: a zero-width space renders as nothing in the diff, so
// "+ image: nginx:1.27\u200b" looks identical to a benign value. Logged, not
// asserted (LOW: approval-only, and image refs with it fail to pull).
func TestQA2InvisibleCharsInDiff(t *testing.T) {
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"args":["--config=/etc/app\u200b.conf"]`))}
	o, _, id := qaOps(t, llm, nil)
	p, _ := o.diagnose(context.Background(), id)
	if p.Status == "proposed" && strings.Contains(p.Diff, "\u200b") {
		t.Logf("LOW: zero-width char shown raw in an approvable diff (status=%s)", p.Status)
	}
}
