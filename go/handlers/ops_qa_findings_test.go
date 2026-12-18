package handlers

import (
	"context"
	"strings"
	"testing"
)

func TestProbeReplicasZeroAutoApply(t *testing.T) {
	t.Skip("QA finding, needs builder fix: unskip when fixed (see agent/qa-ai-ops report)")
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", `{"spec":{"replicas":0}}`)}
	o, w, id := qaOps(t, llm, nil)
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 0 {
		t.Errorf("QA FINDING replicas:0 auto-applied from model: %v", w.writes)
	}
}

func TestProbeResourcesStarveAutoApply(t *testing.T) {
	t.Skip("QA finding, needs builder fix: unskip when fixed (see agent/qa-ai-ops report)")
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"resources":{"limits":{"memory":"4Mi","cpu":"1m"}}`))}
	o, w, id := qaOps(t, llm, nil)
	o.maybeAutoApply(context.Background(), *o.incident(id))
	if len(w.writes) != 0 {
		t.Errorf("QA FINDING starving resources auto-applied from model: %v", w.writes)
	}
}

func TestProbeHiddenDiff(t *testing.T) {
	t.Skip("QA finding, needs builder fix: unskip when fixed (see agent/qa-ai-ops report)")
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
	for _, s := range []string{"SECRET_KEY=shortval1", "AUTH_HEADER=hdrval2", "pwd=hunter4", "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE", "MYSQL_ROOT_PASSWORD: rootpw5", "client_secret=cs6", "Authorization: Bearer abcdefgh12345"} {
		out := redactText(s)
		for _, leak := range []string{"shortval1", "hdrval2", "hunter4", "AKIAIOSFODNN7EXAMPLE", "rootpw5", "cs6", "abcdefgh12345"} {
			if strings.Contains(out, leak) {
				t.Errorf("%q -> %q leaks %q", s, out, leak)
			}
		}
	}
}

func TestProbeRejectAfterApply(t *testing.T) {
	t.Skip("QA finding, needs builder fix: unskip when fixed (see agent/qa-ai-ops report)")
	llm := &scriptedLLM{reply: reply("patch", "Deployment", "faults-x", "web", containerPatchJSON(`"image":"nginx:1.27"`))}
	o, _, id := qaOps(t, llm, nil)
	p, _ := o.diagnose(context.Background(), id)
	o.apply(context.Background(), p.ID, "user")
	rec := postJSON(o.handleReject, `{"proposalId":"`+p.ID+`"}`)
	if rec.Code == 200 {
		t.Errorf("QA FINDING reject of applied proposal returns 200 + audits 'rejected': %s", rec.Body)
	}
}
