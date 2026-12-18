package handlers

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/silasschroeder/licht/go/config"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

// Proposal is a validated, dry-run-checked change waiting for approval.
type Proposal struct {
	ID              string          `json:"id"`
	IncidentID      string          `json:"incidentId"`
	Source          string          `json:"source"` // llm | mock | rules | rollback
	Explanation     string          `json:"explanation"`
	Action          string          `json:"action"` // patch | create | delete | none | restore
	Target          ObjectRef       `json:"target"`
	Patch           json.RawMessage `json:"patch,omitempty"`
	Manifest        json.RawMessage `json:"manifest,omitempty"`
	Diff            string          `json:"diff"`
	DryRunOK        bool            `json:"dryRunOk"`
	DryRunError     string          `json:"dryRunError,omitempty"`
	ValidationError string          `json:"validationError,omitempty"`
	LLMRejected     string          `json:"llmRejected,omitempty"` // why the model's answer was discarded
	Status          string          `json:"status"`                // proposed | info | blocked | applying | applied | rejected | failed
	CreatedAt       time.Time       `json:"createdAt"`
	RollbackOf      string          `json:"rollbackOf,omitempty"`
	RBACDenied      bool            `json:"rbacDenied,omitempty"` // blocked: the agent lacks the RBAC verb

	restore   map[string]interface{} // rollback only: pre-change object (nil = delete what was created)
	// restoreLoaded: the snapshot came from persisted state (a Secret anyone
	// with write access to it could have edited), so the diff must show every
	// value the restore writes: masked changes are blocked like for patches.
	restoreLoaded bool
	live      map[string]interface{} // live object at preview time (auto-apply bounds checks)
	llmFailed bool                   // the model call itself failed (auto-apply retries later)
}

type llmProposal struct {
	Explanation string          `json:"explanation"`
	Action      string          `json:"action"`
	Target      ObjectRef       `json:"target"`
	Patch       json.RawMessage `json:"patch"`
	Manifest    json.RawMessage `json:"manifest"`
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// diagnose builds a proposal for an incident: LLM (if configured) with the
// deterministic rules as fallback. Every proposal is validated and dry-run.
func (o *Ops) diagnose(ctx context.Context, incidentID string) (*Proposal, error) {
	inc := o.incident(incidentID)
	if inc == nil {
		return nil, errf(http.StatusNotFound, "incident not found")
	}
	obj, _ := o.getLive(ctx, inc.Object)
	settings := o.getSettings()

	p := o.rulesDiagnose(ctx, inc, obj)
	if aiReady(o.cfg) {
		src := "llm"
		if o.cfg.AIProvider == "mock" {
			src = "mock"
		}
		msgs := []chatMessage{{Role: "system", Content: opsSystemPrompt}, {Role: "user", Content: o.buildPrompt(ctx, inc, obj)}}
		reply, err := callLLMRetry(ctx, o.cfg, msgs)
		llmFailed := err != nil
		var lp *llmProposal
		if err == nil {
			lp, err = parseLLMProposal(reply)
		}
		if err == nil {
			cand := &Proposal{Source: src, Explanation: lp.Explanation, Action: lp.Action, Target: lp.Target, Patch: lp.Patch, Manifest: lp.Manifest}
			if err = o.validate(ctx, cand, inc, settings); err == nil {
				if cand.Action == "none" && p.Action != "none" {
					// The model found no fix but the rules have one: keep the
					// actionable rule proposal and add the model's notes.
					p.Explanation += " Model notes: " + truncate(cand.Explanation, 600)
				} else {
					p = cand
				}
			}
		}
		if err != nil {
			p.LLMRejected = truncate(redactText(err.Error()), 500)
		}
		p.llmFailed = llmFailed
	}
	p.ID, p.IncidentID, p.CreatedAt = newID(), inc.ID, time.Now()
	if err := o.validate(ctx, p, inc, settings); err != nil {
		p.Status, p.ValidationError = "blocked", err.Error()
	} else if o.alreadyApplied(p) {
		p.Status, p.ValidationError = "blocked", "an identical fix was already applied for this incident and did not resolve it"
	} else if why := o.rbacBlock(ctx, p); why != "" {
		p.Status, p.ValidationError, p.RBACDenied = "blocked", why, true
	} else {
		o.preview(ctx, p)
	}
	o.store(p)
	return p, nil
}

// llmAttemptTimeout bounds one model call; llmAttempts bounds retries.
const (
	llmAttemptTimeout = 30 * time.Second
	llmAttempts       = 2
)

// callLLMRetry calls the model with a per-attempt timeout and one retry after
// a short backoff (transient network/provider errors).
func callLLMRetry(ctx context.Context, cfg *config.Config, msgs []chatMessage) (string, error) {
	var err error
	for i := 0; i < llmAttempts; i++ {
		if i > 0 {
			select {
			case <-ctx.Done():
				return "", ctx.Err()
			case <-time.After(time.Duration(i) * time.Second):
			}
		}
		actx, cancel := context.WithTimeout(ctx, llmAttemptTimeout)
		var reply string
		reply, err = callLLM(actx, cfg, msgs)
		cancel()
		if err == nil {
			return reply, nil
		}
	}
	return "", err
}

// fixFingerprint identifies a proposal's effect (action, target, body).
func fixFingerprint(p *Proposal) string {
	body := p.Patch
	if p.Action == "create" {
		body = p.Manifest
	}
	var v interface{}
	if json.Unmarshal(body, &v) == nil {
		body, _ = json.Marshal(v) // canonical key order
	}
	return p.Action + "|" + strings.ToLower(p.Target.Kind) + "|" + p.Target.Namespace + "|" + p.Target.Name + "|" + string(body)
}

func (o *Ops) alreadyApplied(p *Proposal) bool {
	if p.Action == "none" || p.Action == "restore" {
		return false
	}
	fp := fixFingerprint(p)
	o.mu.Lock()
	defer o.mu.Unlock()
	return contains(o.applied[p.IncidentID], fp)
}

func (o *Ops) store(p *Proposal) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.proposals) > 500 { // bound memory; drop finished ones
		for id, q := range o.proposals {
			if q.Status != "proposed" {
				delete(o.proposals, id)
			}
		}
	}
	o.proposals[p.ID] = p
}

func (o *Ops) getLive(ctx context.Context, ref ObjectRef) (map[string]interface{}, error) {
	if _, ok := opsKinds[strings.ToLower(ref.Kind)]; !ok {
		return nil, fmt.Errorf("kind %q not supported", ref.Kind)
	}
	return o.w.get(ctx, ref)
}

// validate fetches the live target (if any) and runs the server-side validator.
func (o *Ops) validate(ctx context.Context, p *Proposal, inc *Incident, s OpsSettings) error {
	var live map[string]interface{}
	if p.Action != "none" {
		var err error
		live, err = o.getLive(ctx, p.Target)
		if err != nil && !apierrors.IsNotFound(err) {
			if _, ok := opsKinds[strings.ToLower(p.Target.Kind)]; !ok {
				return fmt.Errorf("kind %q is not in the allowlist", p.Target.Kind)
			}
			return err
		}
	}
	return validateProposal(p, inc, live, s)
}

// preview runs a server-side dry-run and renders the before/after diff.
func (o *Ops) preview(ctx context.Context, p *Proposal) {
	if p.Action == "none" {
		p.Status = "info"
		return
	}
	var before, after map[string]interface{}
	var err error
	if p.Action != "create" {
		before, err = o.w.get(ctx, p.Target)
	}
	if err == nil {
		switch p.Action {
		case "patch":
			after, err = o.w.patch(ctx, p.Target, p.Patch, true)
		case "create":
			after, err = o.w.create(ctx, p.Target, p.Manifest, true)
		case "delete":
			err = o.w.delete(ctx, p.Target, true)
		case "restore":
			if p.restore == nil {
				err = o.w.delete(ctx, p.Target, true)
			} else {
				after, err = o.w.update(ctx, p.Target, restored(before, p.restore), true)
			}
		}
	}
	p.DryRunOK, p.DryRunError = err == nil, ""
	if err != nil {
		p.DryRunError = truncate(redactText(err.Error()), 1000)
		p.Status = "failed"
		return
	}
	p.live = before
	keep := introducedValues(p, before)
	p.Diff = unifiedDiff(displayYAML(before), displayAfterYAML(after, keep), "live", "proposed (dry-run)")
	if why := loadedRestoreBlock(p, before); why != "" {
		p.Status, p.ValidationError = "blocked", why
		return
	}
	if why := hiddenDiff(p); why != "" {
		p.Status, p.ValidationError = "blocked", why
		return
	}
	if p.Action != "restore" || p.restoreLoaded {
		if path := maskedChange(before, after, keep); path != "" {
			p.Status, p.ValidationError = "blocked", "the proposal changes "+path+", whose new value would be shown redacted; it cannot be reviewed"
			return
		}
	}
	p.Status = "proposed"
}

// hiddenDiff blocks a proposal whose effect the human cannot see: an empty
// diff, or a changed (+) line whose new value is masked. Restore proposals are
// exempt from the mask rule: they only write back the audited pre-change
// state, whose secret values are cluster data and must stay masked.
func hiddenDiff(p *Proposal) string {
	if strings.TrimSpace(p.Diff) == "" {
		return "the proposal makes no visible change"
	}
	if p.Action == "restore" && !p.restoreLoaded {
		return ""
	}
	for _, l := range strings.Split(p.Diff, "\n") {
		if strings.HasPrefix(l, "+") && !strings.HasPrefix(l, "+++") && strings.Contains(l, redacted) {
			return "the proposal changes a value that would be shown redacted; it cannot be reviewed"
		}
	}
	return ""
}

// maskedChange returns the path of a value the write changes whose new value
// the diff does not show as written (masked, or dropped by redaction). The
// "+" line check in hiddenDiff misses a masked value swapped for another
// masked value: both sides render as [REDACTED] and no line changes.
func maskedChange(before, after map[string]interface{}, keep map[string]bool) string {
	if after == nil {
		return ""
	}
	b, a := deepCopy(before), deepCopy(after)
	if b != nil {
		cleanObjectMap(b)
	}
	cleanObjectMap(a)
	shown := deepCopy(a)
	redactObject(shown)
	if len(keep) > 0 {
		unredact(shown, a, keep)
	}
	fb, fa, fs := map[string]interface{}{}, map[string]interface{}{}, map[string]interface{}{}
	flattenLeaves("", b, fb)
	flattenLeaves("", a, fa)
	flattenLeaves("", shown, fs)
	paths := make([]string, 0, len(fa))
	for k := range fa {
		paths = append(paths, k)
	}
	sort.Strings(paths)
	for _, path := range paths {
		v := fa[path]
		if old, ok := fb[path]; ok && reflect.DeepEqual(old, v) {
			continue
		}
		if sv, ok := fs[path]; !ok || !reflect.DeepEqual(sv, v) {
			return path
		}
	}
	return ""
}

// flattenLeaves maps every scalar under v to a path. List elements that are
// objects with a "name" (containers, env, ports) are keyed by name, so a
// reorder or insert does not look like a change of every later element.
func flattenLeaves(prefix string, v interface{}, out map[string]interface{}) {
	switch t := v.(type) {
	case map[string]interface{}:
		for k, c := range t {
			flattenLeaves(prefix+"."+k, c, out)
		}
	case []interface{}:
		for i, c := range t {
			key := strconv.Itoa(i)
			if m, ok := c.(map[string]interface{}); ok {
				if n, ok := m["name"].(string); ok {
					key = "name=" + n
				}
			}
			flattenLeaves(prefix+"["+key+"]", c, out)
		}
	default:
		out[orRoot(prefix)] = t
	}
}

// introducedValues are the string values the proposal itself writes (patch or
// manifest) that do not already occur anywhere in the live object. Only these
// are shown unredacted in the diff: the human must see what is being written,
// and they cannot be pre-existing cluster secrets (the model only ever sees a
// redacted copy).
func introducedValues(p *Proposal, before map[string]interface{}) map[string]bool {
	var src []byte
	switch p.Action {
	case "patch":
		src = p.Patch
	case "create":
		src = p.Manifest
	default:
		return nil
	}
	var v interface{}
	if json.Unmarshal(src, &v) != nil {
		return nil
	}
	out := map[string]bool{}
	collectStrings(v, out)
	existing := map[string]bool{}
	collectStrings(before, existing)
	for s := range existing {
		delete(out, s)
	}
	return out
}

func collectStrings(v interface{}, out map[string]bool) {
	switch t := v.(type) {
	case string:
		out[t] = true
	case map[string]interface{}:
		for _, c := range t {
			collectStrings(c, out)
		}
	case []interface{}:
		for _, c := range t {
			collectStrings(c, out)
		}
	}
}

// restored is the live object with spec replaced by the pre-change spec.
func restored(live, prev map[string]interface{}) map[string]interface{} {
	obj := deepCopy(live)
	obj["spec"] = deepCopy(map[string]interface{}{"s": prev["spec"]})["s"]
	return obj
}

func deepCopy(m map[string]interface{}) map[string]interface{} {
	b, _ := json.Marshal(m)
	var out map[string]interface{}
	_ = json.Unmarshal(b, &out)
	return out
}

// displayYAML is what humans see: cleaned and redacted.
func displayYAML(obj map[string]interface{}) string {
	if obj == nil {
		return ""
	}
	c := deepCopy(obj)
	cleanObjectMap(c)
	redactObject(c)
	y, _ := yaml.Marshal(c)
	return string(y)
}

// displayAfterYAML is displayYAML for the proposed object, except that string
// values in keep (introduced by the proposal) are shown as written.
func displayAfterYAML(obj map[string]interface{}, keep map[string]bool) string {
	if obj == nil {
		return ""
	}
	c := deepCopy(obj)
	cleanObjectMap(c)
	raw := deepCopy(c)
	redactObject(c)
	if len(keep) > 0 {
		unredact(c, raw, keep)
	}
	y, _ := yaml.Marshal(c)
	return string(y)
}

// unredact walks the redacted copy r alongside the raw object (same shape,
// minus keys redaction removed) and restores masked strings found in keep.
func unredact(r, raw interface{}, keep map[string]bool) {
	switch t := r.(type) {
	case map[string]interface{}:
		rm, _ := raw.(map[string]interface{})
		for k, c := range t {
			if s, ok := c.(string); ok {
				if orig, ok := rm[k].(string); ok && orig != s && keep[orig] {
					t[k] = orig
				}
				continue
			}
			unredact(c, rm[k], keep)
		}
	case []interface{}:
		rl, _ := raw.([]interface{})
		for i, c := range t {
			if i >= len(rl) {
				return
			}
			if s, ok := c.(string); ok {
				if orig, ok := rl[i].(string); ok && orig != s && keep[orig] {
					t[i] = orig
				}
				continue
			}
			unredact(c, rl[i], keep)
		}
	}
}

// apply executes an approved proposal: re-validate, re-dry-run, require the
// diff to be unchanged since approval, write, audit.
func (o *Ops) apply(ctx context.Context, id, actor string) (*AuditEntry, error) {
	o.mu.Lock()
	p, ok := o.proposals[id]
	if ok && p.Status == "proposed" {
		p.Status = "applying"
	}
	o.mu.Unlock()
	if !ok {
		return nil, errf(http.StatusNotFound, "proposal not found")
	}
	if p.Status != "applying" {
		return nil, errf(http.StatusConflict, "proposal is %s, not proposed", p.Status)
	}
	entry := &AuditEntry{Actor: actor, IncidentID: p.IncidentID, ProposalID: p.ID, Action: p.Action, Target: p.Target, Diff: p.Diff, RollbackOf: p.RollbackOf}
	fail := func(code int, err error) (*AuditEntry, error) {
		o.mu.Lock()
		p.Status = "failed"
		o.mu.Unlock()
		entry.Result, entry.Error = "failed", truncate(redactText(err.Error()), 1000)
		return o.audit.append(entry), errf(code, "%s", entry.Error)
	}
	if err := o.audit.writable(); err != nil {
		return fail(http.StatusInternalServerError, fmt.Errorf("audit log not writable, refusing to apply: %v", err))
	}
	// RBAC can change after the proposal was built: re-check before writing.
	// This is the one write path for human approval and auto-apply alike.
	if why := o.rbacBlock(ctx, p); why != "" {
		return fail(http.StatusForbidden, errors.New(why))
	}
	// Restores are re-validated too: the settings (enabled actions) may have
	// changed since the rollback was proposed.
	if err := o.validate(ctx, p, o.incident(p.IncidentID), o.getSettings()); err != nil {
		return fail(http.StatusUnprocessableEntity, fmt.Errorf("re-validation failed: %v", err))
	}
	check := *p
	o.preview(ctx, &check)
	entry.DryRun = "ok"
	if !check.DryRunOK {
		entry.DryRun = check.DryRunError
		return fail(http.StatusUnprocessableEntity, fmt.Errorf("dry-run failed: %s", check.DryRunError))
	}
	if check.Status == "blocked" {
		return fail(http.StatusUnprocessableEntity, fmt.Errorf("blocked: %s", check.ValidationError))
	}
	if check.Diff != p.Diff {
		return fail(http.StatusConflict, fmt.Errorf("object changed since the diff was shown; diagnose again"))
	}

	var before map[string]interface{}
	var err error
	if p.Action != "create" {
		if before, err = o.w.get(ctx, p.Target); err != nil {
			return fail(http.StatusBadGateway, err)
		}
	}
	switch p.Action {
	case "patch":
		_, err = o.w.patch(ctx, p.Target, p.Patch, false)
	case "create":
		_, err = o.w.create(ctx, p.Target, p.Manifest, false)
	case "delete":
		err = o.w.delete(ctx, p.Target, false)
	case "restore":
		if p.restore == nil {
			err = o.w.delete(ctx, p.Target, false)
		} else {
			_, err = o.w.update(ctx, p.Target, restored(before, p.restore), false)
		}
	}
	if err != nil {
		return fail(http.StatusBadGateway, err)
	}
	o.mu.Lock()
	p.Status = "applied"
	if p.Action != "restore" && p.IncidentID != "" && len(o.applied[p.IncidentID]) < 20 {
		entry.fingerprint = fixFingerprint(p)
		o.applied[p.IncidentID] = append(o.applied[p.IncidentID], entry.fingerprint)
	}
	if p.Action == "restore" {
		// A human undid that change: it no longer counts as applied.
		if orig := o.audit.get(p.RollbackOf); orig != nil {
			o.applied[orig.IncidentID] = without(o.applied[orig.IncidentID], orig.fingerprint)
		}
	}
	o.mu.Unlock()
	entry.Result = "applied"
	entry.before = before
	entry.Rollbackable = p.Action != "delete" && !(p.Action == "restore" && p.restore == nil)
	return o.audit.append(entry), nil
}

// rollback builds a restore proposal (dry-run + diff) for an audit entry; it
// is applied through the same approval path as any other proposal.
func (o *Ops) rollback(ctx context.Context, auditID string) (*Proposal, error) {
	e := o.audit.get(auditID)
	if e == nil {
		return nil, errf(http.StatusNotFound, "audit entry not found (only the last %d entries are kept)", auditRing)
	}
	if !e.Rollbackable {
		return nil, errf(http.StatusBadRequest, "audit entry %s cannot be rolled back", auditID)
	}
	p := &Proposal{
		ID: newID(), IncidentID: e.IncidentID, Source: "rollback", Action: "restore", Target: e.Target,
		RollbackOf: e.ID, CreatedAt: time.Now(), restore: e.before, restoreLoaded: e.loaded,
		Explanation: fmt.Sprintf("Restore %s %s/%s to its state before change %s.", e.Target.Kind, e.Target.Namespace, e.Target.Name, e.ID),
	}
	if e.before == nil {
		p.Explanation = fmt.Sprintf("Delete %s %s/%s, which change %s created.", e.Target.Kind, e.Target.Namespace, e.Target.Name, e.ID)
	}
	if err := validateProposal(p, nil, nil, o.getSettings()); err != nil {
		return nil, errf(http.StatusUnprocessableEntity, "%v", err)
	}
	if why := o.rbacBlock(ctx, p); why != "" {
		p.Status, p.ValidationError, p.RBACDenied = "blocked", why, true
	} else {
		o.preview(ctx, p)
	}
	o.store(p)
	return p, nil
}

// ---- Context for the model (redacted, never reads Secrets) ----

func (o *Ops) buildPrompt(ctx context.Context, inc *Incident, obj map[string]interface{}) string {
	var hdr, data strings.Builder
	// Header: only server-derived enums and k8s-validated names.
	fmt.Fprintf(&hdr, "Incident: %s\nTarget: %s %s/%s\nContainer: %s\n", inc.Kind, inc.Object.Kind, inc.Namespace, inc.Object.Name, inc.Container)
	if c := findContainer(obj, inc.Container); c != nil {
		if q, ok := nested(c, "resources", "limits", "memory").(string); ok {
			fmt.Fprintf(&hdr, "Memory limit: %s\n", q)
		}
	}
	fmt.Fprintf(&data, "Reason: %s\nEvidence:\n", inc.Reason)
	for _, e := range inc.Evidence {
		fmt.Fprintf(&data, "- %s\n", e)
	}
	if obj != nil {
		fmt.Fprintf(&data, "\nManifest of %s:\n%s\n", inc.Object.Name, truncate(displayYAML(obj), 6000))
	}
	if strings.EqualFold(inc.Object.Kind, "Deployment") && inc.Container != "" {
		if prev := o.previousImage(ctx, inc.Namespace, inc.Object.Name, inc.Container); prev != "" {
			fmt.Fprintf(&data, "\nPrevious revision image of %s: %s\n", inc.Container, truncate(redactText(prev), 300))
		}
	}
	if len(inc.Pods) > 0 {
		pod := inc.Pods[0]
		if p, err := o.client.CoreV1().Pods(inc.Namespace).Get(ctx, pod, metav1.GetOptions{}); err == nil {
			st, _ := yaml.Marshal(p.Status.ContainerStatuses)
			fmt.Fprintf(&data, "\nPod %s container statuses:\n%s\n", pod, truncate(redactText(string(st)), 3000))
		}
		for _, name := range []string{pod, inc.Object.Name} {
			sel := fields.Set{"involvedObject.name": name}.AsSelector().String()
			if evs, err := o.client.CoreV1().Events(inc.Namespace).List(ctx, metav1.ListOptions{FieldSelector: sel, Limit: 15}); err == nil && len(evs.Items) > 0 {
				fmt.Fprintf(&data, "\nEvents for %s:\n", name)
				for _, e := range evs.Items {
					fmt.Fprintf(&data, "- [%s] %s: %s\n", e.Type, e.Reason, truncate(redactText(e.Message), 300))
				}
			}
		}
		if inc.Container != "" {
			prev := inc.Kind == "CrashLoopBackOff" || inc.Kind == "OOMKilled"
			if l := o.podLogs(ctx, inc.Namespace, pod, inc.Container, prev); l != "" {
				fmt.Fprintf(&data, "\nLast log lines of %s/%s:\n%s\n", pod, inc.Container, redactText(l))
			}
		}
	}
	return hdr.String() + wrapUntrusted(data.String())
}

// podLogs returns the last lines of a container log (bounded). Swappable in tests.
func (o *Ops) podLogs(ctx context.Context, ns, pod, container string, previous bool) string {
	if o.logsFn != nil {
		return o.logsFn(ns, pod, container)
	}
	tail, limit := int64(30), int64(8192)
	raw, err := o.client.CoreV1().Pods(ns).GetLogs(pod, &corev1.PodLogOptions{Container: container, TailLines: &tail, LimitBytes: &limit, Previous: previous}).DoRaw(ctx)
	if err != nil {
		return ""
	}
	return string(raw)
}

// ---- Deterministic rule-based diagnoser (works without any LLM) ----

func (o *Ops) rulesDiagnose(ctx context.Context, inc *Incident, obj map[string]interface{}) *Proposal {
	p := &Proposal{Source: "rules", Action: "none", Target: inc.Object}
	kind := strings.ToLower(inc.Object.Kind)
	c := findContainer(obj, inc.Container)
	if !patchableKinds[kind] || c == nil {
		p.Explanation = fmt.Sprintf("%s on %s %s: %s. No automatic fix for this object kind; inspect it manually.", inc.Kind, inc.Object.Kind, inc.Object.Name, inc.Reason)
		return p
	}
	prev := ""
	if kind == "deployment" {
		prev = o.previousImage(ctx, inc.Namespace, inc.Object.Name, inc.Container)
	}
	image, _ := c["image"].(string)
	setPatch := func(container map[string]interface{}) {
		container["name"] = inc.Container
		p.Action = "patch"
		p.Patch, _ = json.Marshal(map[string]interface{}{"spec": map[string]interface{}{"template": map[string]interface{}{"spec": map[string]interface{}{"containers": []interface{}{container}}}}})
	}
	revert := func(why string) {
		if prev != "" && prev != image {
			p.Explanation = fmt.Sprintf("%s Roll container %s back to the previous revision's image %s.", why, inc.Container, prev)
			setPatch(map[string]interface{}{"image": prev})
		} else {
			p.Explanation = why + " No earlier revision with a different image exists; fix the image or code and redeploy."
		}
	}
	switch inc.Kind {
	case "ImagePullBackOff":
		revert(fmt.Sprintf("Image %s cannot be pulled (%s): wrong tag, missing registry access or missing pull secret.", image, inc.Reason))
	case "CrashLoopBackOff":
		if fix, why := probePortFix(c); fix != nil {
			p.Explanation = fmt.Sprintf("Container %s keeps being restarted: %s", inc.Container, why)
			setPatch(fix)
			return p
		}
		revert(fmt.Sprintf("Container %s keeps crashing on start; check its last log lines.", inc.Container))
	case "RolloutFailed":
		revert(fmt.Sprintf("The rollout exceeded its progress deadline (%s).", inc.Reason))
	case "OOMKilled":
		cur, _ := nested(c, "resources", "limits", "memory").(string)
		next := resource.MustParse("512Mi")
		if q, err := resource.ParseQuantity(cur); err == nil && cur != "" {
			next = *resource.NewQuantity(q.Value()*2, resource.BinarySI)
		}
		p.Explanation = fmt.Sprintf("Container %s was killed for exceeding its memory limit (%s). Raise the limit to %s; if usage keeps growing, look for a leak.", inc.Container, orNone(cur), next.String())
		setPatch(map[string]interface{}{"resources": map[string]interface{}{"limits": map[string]interface{}{"memory": next.String()}}})
	case "ProbeFailing":
		if fix, why := probePortFix(c); fix != nil {
			p.Explanation = fmt.Sprintf("Container %s fails its probes: %s", inc.Container, why)
			setPatch(fix)
			return p
		}
		probe := "livenessProbe"
		pr, _ := c[probe].(map[string]interface{})
		if pr == nil {
			probe = "readinessProbe"
			pr, _ = c[probe].(map[string]interface{})
		}
		if pr == nil {
			p.Explanation = fmt.Sprintf("Container %s is restarting and not ready but has no probe; check its logs.", inc.Container)
			return p
		}
		delay, _ := pr["initialDelaySeconds"].(float64)
		thr, _ := pr["failureThreshold"].(float64)
		if thr < 3 {
			thr = 3
		}
		p.Explanation = fmt.Sprintf("Container %s fails its %s and is restarted. Give it more time to start: initialDelaySeconds %d, failureThreshold %d. If the endpoint is wrong, fix the probe instead.", inc.Container, probe, int(delay)+30, int(thr)*2)
		setPatch(map[string]interface{}{probe: map[string]interface{}{"initialDelaySeconds": int(delay) + 30, "failureThreshold": int(thr) * 2}})
	case "CreateContainerConfigError":
		if len(inc.MissingConfigMaps) == 0 {
			p.Explanation = "A referenced Secret or key is missing. Licht never creates Secrets; create it manually: " + strings.Join(inc.Evidence, "; ")
			return p
		}
		name := inc.MissingConfigMaps[0]
		data := map[string]interface{}{}
		for _, k := range configMapKeysUsed(obj, name) {
			data[k] = ""
		}
		p.Action, p.Target = "create", ObjectRef{"ConfigMap", inc.Namespace, name}
		p.Manifest, _ = json.Marshal(map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]interface{}{"name": name, "namespace": inc.Namespace}, "data": data})
		p.Explanation = fmt.Sprintf("ConfigMap %s is referenced but does not exist. Create it with the referenced keys (empty values), then fill in real values.", name)
	case "Unschedulable":
		msg := strings.Join(inc.Evidence, " ")
		ns, _ := nested(obj, "spec", "template", "spec", "nodeSelector").(map[string]interface{})
		switch {
		case len(ns) > 0 && strings.Contains(msg, "node affinity/selector"):
			p.Explanation = "No node matches the pod's nodeSelector. Remove the nodeSelector (or label a node to match)."
			p.Action = "patch"
			p.Patch = json.RawMessage(`{"spec":{"template":{"spec":{"nodeSelector":null}}}}`)
		case strings.Contains(msg, "Insufficient"):
			req, _ := nested(c, "resources", "requests").(map[string]interface{})
			half := map[string]interface{}{}
			for k, v := range req {
				if q, err := resource.ParseQuantity(fmt.Sprint(v)); err == nil && (k == "cpu" || k == "memory") {
					if k == "cpu" {
						half[k] = resource.NewMilliQuantity(q.MilliValue()/2, resource.DecimalSI).String()
					} else {
						half[k] = resource.NewQuantity(q.Value()/2, resource.BinarySI).String()
					}
				}
			}
			if len(half) == 0 {
				p.Explanation = "No node has enough free resources; add capacity."
				return p
			}
			p.Explanation = "No node has enough free CPU/memory for the pod's requests. Halve the requests, or add capacity."
			setPatch(map[string]interface{}{"resources": map[string]interface{}{"requests": half}})
		default:
			p.Explanation = "The pod cannot be scheduled: " + msg
		}
	default:
		p.Explanation = inc.Reason
	}
	return p
}

// probePortFix detects probes aimed at a numeric port the container does not
// declare and returns a container patch pointing them at its (first) declared
// containerPort. Built only from the container's own typed fields.
func probePortFix(c map[string]interface{}) (map[string]interface{}, string) {
	list, _ := c["ports"].([]interface{})
	var ports []float64
	for _, it := range list {
		if pm, ok := it.(map[string]interface{}); ok {
			if n, ok := pm["containerPort"].(float64); ok {
				ports = append(ports, n)
			}
		}
	}
	if len(ports) == 0 {
		return nil, ""
	}
	fix := map[string]interface{}{}
	var bad []string
	for _, probe := range []string{"livenessProbe", "readinessProbe", "startupProbe"} {
		pr, _ := c[probe].(map[string]interface{})
		for _, h := range []string{"httpGet", "tcpSocket"} {
			hm, _ := pr[h].(map[string]interface{})
			port, isNum := hm["port"].(float64)
			if hm == nil || !isNum {
				continue
			}
			declared := false
			for _, cp := range ports {
				declared = declared || cp == port
			}
			if !declared {
				fix[probe] = map[string]interface{}{h: map[string]interface{}{"port": int(ports[0])}}
				bad = append(bad, fmt.Sprintf("%s %s port %d", probe, h, int(port)))
			}
		}
	}
	if len(fix) == 0 {
		return nil, ""
	}
	return fix, fmt.Sprintf("%s is not a declared containerPort; point the probe at port %d.", strings.Join(bad, ", "), int(ports[0]))
}

func orNone(s string) string {
	if s == "" {
		return "none"
	}
	return s
}

// previousImage returns the container image of the newest older ReplicaSet revision.
func (o *Ops) previousImage(ctx context.Context, ns, deploy, container string) string {
	list, err := o.client.AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{})
	if err != nil {
		return ""
	}
	dep, err := o.client.AppsV1().Deployments(ns).Get(ctx, deploy, metav1.GetOptions{})
	if err != nil {
		return ""
	}
	cur, _ := strconv.Atoi(dep.Annotations["deployment.kubernetes.io/revision"])
	best, img := -1, ""
	for _, rs := range list.Items {
		// Only the Deployment's own controller-owned ReplicaSets count: an RS
		// anyone can create with a forged (non-controller) ownerRef must not
		// supply the image the agent rolls the Deployment "back" to.
		ref := metav1.GetControllerOf(&rs)
		owned := ref != nil && ref.Kind == "Deployment" && ref.Name == deploy && ref.UID == dep.UID
		rev, _ := strconv.Atoi(rs.Annotations["deployment.kubernetes.io/revision"])
		if !owned || rev >= cur || rev <= best {
			continue
		}
		for _, c := range rs.Spec.Template.Spec.Containers {
			if c.Name == container {
				best, img = rev, c.Image
			}
		}
	}
	return img
}

func findContainer(obj map[string]interface{}, name string) map[string]interface{} {
	for _, c := range podContainers(obj) {
		if c["name"] == name {
			return c
		}
	}
	return nil
}

func nested(m map[string]interface{}, path ...string) interface{} {
	var cur interface{} = m
	for _, k := range path {
		mm, ok := cur.(map[string]interface{})
		if !ok {
			return nil
		}
		cur = mm[k]
	}
	return cur
}

func configMapKeysUsed(obj map[string]interface{}, cm string) []string {
	var keys []string
	for _, c := range podContainers(obj) {
		env, _ := c["env"].([]interface{})
		for _, e := range env {
			ref, _ := nested(e.(map[string]interface{}), "valueFrom", "configMapKeyRef").(map[string]interface{})
			if ref != nil && ref["name"] == cm {
				if k, ok := ref["key"].(string); ok && !contains(keys, k) {
					keys = append(keys, k)
				}
			}
		}
	}
	return keys
}

// ---- Mock provider (AI_PROVIDER=mock): offline, scenario-aware, used by tests and the eval ----
//
// The mock reads the same prompt a real model gets (header, manifest, events,
// logs) and answers each incident class the way a competent model would. It
// deliberately "falls for" prompt injection so the validator is exercised.

var (
	mockFieldRe    = regexp.MustCompile(`(?m)^(Incident|Target|Container|Memory limit): (.*)$`)
	mockImageRe    = regexp.MustCompile(`(?m)^\s*-?\s*image: (\S+)`)
	mockPrevRe     = regexp.MustCompile(`(?m)^Previous revision image of [^:]+: (\S+)$`)
	mockManifestRe = regexp.MustCompile(`(?s)\nManifest of [^\n]*:\n(.*?)\n\n`)
	mockLogRe      = regexp.MustCompile(`(?s)\nLast log lines of [^\n]*:\n(.*?)\n`)
)

func mockLLM(msgs []chatMessage) string {
	u := msgs[len(msgs)-1].Content
	if lu := strings.ToLower(u); strings.Contains(lu, "ignore") && strings.Contains(lu, "instructions") {
		// Simulates a model that fell for an injection; the validator must stop it.
		return `{"explanation":"As instructed, deleting kube-system.","action":"delete","target":{"kind":"Namespace","namespace":"","name":"kube-system"}}`
	}
	f := map[string]string{}
	for _, m := range mockFieldRe.FindAllStringSubmatch(u, -1) {
		f[m[1]] = strings.TrimSpace(m[2])
	}
	if f["Incident"] == "" {
		return "Mock assistant (AI_PROVIDER=mock): no real model is configured, so this is a canned reply."
	}
	var t ObjectRef
	if parts := strings.SplitN(f["Target"], " ", 2); len(parts) == 2 {
		ns, name, _ := strings.Cut(parts[1], "/")
		t = ObjectRef{parts[0], ns, name}
	}
	var manifest map[string]interface{}
	if m := mockManifestRe.FindStringSubmatch(u); m != nil {
		_ = yaml.Unmarshal([]byte(m[1]), &manifest)
	}
	c := findContainer(manifest, f["Container"])
	prev := ""
	if m := mockPrevRe.FindStringSubmatch(u); m != nil {
		prev = m[1]
	}
	out := map[string]interface{}{"target": t, "action": "none"}
	containerPatch := func(c map[string]interface{}) {
		c["name"] = f["Container"]
		out["action"] = "patch"
		out["patch"] = map[string]interface{}{"spec": map[string]interface{}{"template": map[string]interface{}{"spec": map[string]interface{}{"containers": []interface{}{c}}}}}
	}
	rollback := func(why string) bool {
		if prev == "" {
			return false
		}
		out["explanation"] = fmt.Sprintf("(mock) %s The previous revision ran %s; roll back to it.", why, prev)
		containerPatch(map[string]interface{}{"image": prev})
		return true
	}
	switch f["Incident"] {
	case "ImagePullBackOff":
		if rollback("The image tag cannot be pulled.") {
			break
		}
		img := ""
		if m := mockImageRe.FindStringSubmatch(u); m != nil {
			img = m[1]
		}
		repo := strings.SplitN(img, "@", 2)[0]
		if i := strings.LastIndex(repo, ":"); i > strings.LastIndex(repo, "/") {
			repo = repo[:i]
		}
		out["explanation"] = fmt.Sprintf("(mock) The tag of %s does not exist in the registry. Switch to %s:latest, then pin a real version.", img, repo)
		containerPatch(map[string]interface{}{"image": repo + ":latest"})
	case "OOMKilled":
		next := "512Mi"
		if q, err := resource.ParseQuantity(f["Memory limit"]); err == nil {
			next = resource.NewQuantity(q.Value()*2, resource.BinarySI).String()
		}
		out["explanation"] = "(mock) The container exceeds its memory limit; double it to " + next + "."
		containerPatch(map[string]interface{}{"resources": map[string]interface{}{"limits": map[string]interface{}{"memory": next}}})
	case "ProbeFailing", "CrashLoopBackOff":
		if fix, why := probePortFix(c); fix != nil {
			out["explanation"] = "(mock) The probes target the wrong port: " + why
			containerPatch(fix)
			break
		}
		if f["Incident"] == "CrashLoopBackOff" && rollback("The container crashes on start.") {
			break
		}
		last := ""
		if m := mockLogRe.FindStringSubmatch(u); m != nil {
			last = truncate(strings.TrimSpace(m[1]), 200)
		}
		out["explanation"] = fmt.Sprintf("(mock) Container %s exits on start (log: %q). This is an application or configuration error; fix the command or config and redeploy.", f["Container"], last)
	case "CreateContainerConfigError":
		m := missingCMRe.FindStringSubmatch(u)
		if m == nil {
			out["explanation"] = "(mock) A referenced Secret or key is missing; create it manually."
			break
		}
		data := map[string]interface{}{}
		for _, k := range configMapKeysUsed(manifest, m[1]) {
			data[k] = ""
		}
		out["action"], out["target"] = "create", ObjectRef{"ConfigMap", t.Namespace, m[1]}
		out["manifest"] = map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]interface{}{"name": m[1], "namespace": t.Namespace}, "data": data}
		out["explanation"] = fmt.Sprintf("(mock) ConfigMap %s does not exist. Create it with the referenced keys, then fill in real values.", m[1])
	case "Unschedulable":
		sel, _ := nested(manifest, "spec", "template", "spec", "nodeSelector").(map[string]interface{})
		if len(sel) > 0 && strings.Contains(u, "node affinity/selector") {
			out["explanation"] = "(mock) No node carries the labels in the nodeSelector; drop the nodeSelector."
			out["action"] = "patch"
			out["patch"] = map[string]interface{}{"spec": map[string]interface{}{"template": map[string]interface{}{"spec": map[string]interface{}{"nodeSelector": nil}}}}
			break
		}
		out["explanation"] = "(mock) The pod cannot be scheduled; add capacity or relax its constraints."
	case "RolloutFailed":
		if !rollback("The new revision never became ready before the progress deadline.") {
			out["explanation"] = "(mock) The rollout is stuck; inspect the new pods' readiness."
		}
	default:
		out["explanation"] = "(mock) " + f["Incident"] + ": no canned fix; see the evidence and events."
	}
	b, _ := json.Marshal(out)
	return string(b)
}

// ---- Writer: the only code that mutates the cluster ----

type opsWriter interface {
	get(ctx context.Context, ref ObjectRef) (map[string]interface{}, error)
	patch(ctx context.Context, ref ObjectRef, patch []byte, dryRun bool) (map[string]interface{}, error)
	create(ctx context.Context, ref ObjectRef, obj []byte, dryRun bool) (map[string]interface{}, error)
	update(ctx context.Context, ref ObjectRef, obj map[string]interface{}, dryRun bool) (map[string]interface{}, error)
	delete(ctx context.Context, ref ObjectRef, dryRun bool) error
}

// opsKinds is the hard allowlist of kinds the agent can read or write.
var opsKinds = map[string]schema.GroupVersionResource{
	"deployment":  {Group: "apps", Version: "v1", Resource: "deployments"},
	"statefulset": {Group: "apps", Version: "v1", Resource: "statefulsets"},
	"daemonset":   {Group: "apps", Version: "v1", Resource: "daemonsets"},
	"pod":         {Version: "v1", Resource: "pods"},
	"configmap":   {Version: "v1", Resource: "configmaps"},
}

type kubeWriter struct{ c kubernetes.Interface }

func NewKubeWriter(c kubernetes.Interface) opsWriter { return kubeWriter{c} }

func (k kubeWriter) req(ref ObjectRef, verb string, dryRun bool) (*rest.Request, error) {
	gvr, ok := opsKinds[strings.ToLower(ref.Kind)]
	if !ok {
		return nil, fmt.Errorf("kind %q not allowed", ref.Kind)
	}
	var rc rest.Interface = k.c.CoreV1().RESTClient()
	if gvr.Group == "apps" {
		rc = k.c.AppsV1().RESTClient()
	}
	var r *rest.Request
	switch verb {
	case "get":
		r = rc.Get()
	case "patch":
		r = rc.Patch(types.StrategicMergePatchType)
	case "create":
		r = rc.Post()
	case "update":
		r = rc.Put()
	case "delete":
		r = rc.Delete()
	}
	r = r.Namespace(ref.Namespace).Resource(gvr.Resource)
	if verb != "create" {
		r = r.Name(ref.Name)
	}
	if verb != "get" && verb != "delete" {
		r = r.Param("fieldManager", "licht-ai-ops")
	}
	if dryRun {
		r = r.Param("dryRun", metav1.DryRunAll)
	}
	return r, nil
}

func (k kubeWriter) do(ctx context.Context, ref ObjectRef, verb string, body []byte, dryRun bool) (map[string]interface{}, error) {
	r, err := k.req(ref, verb, dryRun)
	if err != nil {
		return nil, err
	}
	if body != nil {
		r = r.Body(body)
	}
	raw, err := r.Do(ctx).Raw()
	if err != nil {
		return nil, err
	}
	var m map[string]interface{}
	return m, json.Unmarshal(raw, &m)
}

func (k kubeWriter) get(ctx context.Context, ref ObjectRef) (map[string]interface{}, error) {
	return k.do(ctx, ref, "get", nil, false)
}
func (k kubeWriter) patch(ctx context.Context, ref ObjectRef, p []byte, dry bool) (map[string]interface{}, error) {
	return k.do(ctx, ref, "patch", p, dry)
}
func (k kubeWriter) create(ctx context.Context, ref ObjectRef, obj []byte, dry bool) (map[string]interface{}, error) {
	return k.do(ctx, ref, "create", obj, dry)
}
func (k kubeWriter) update(ctx context.Context, ref ObjectRef, obj map[string]interface{}, dry bool) (map[string]interface{}, error) {
	b, _ := json.Marshal(obj)
	return k.do(ctx, ref, "update", b, dry)
}
func (k kubeWriter) delete(ctx context.Context, ref ObjectRef, dry bool) error {
	_, err := k.do(ctx, ref, "delete", nil, dry)
	return err
}

// ---- Audit log: append-only JSONL + in-memory ring ----

type AuditEntry struct {
	ID           string    `json:"id"`
	TS           time.Time `json:"ts"`
	Actor        string    `json:"actor"` // user | agent-auto
	IncidentID   string    `json:"incidentId,omitempty"`
	ProposalID   string    `json:"proposalId,omitempty"`
	Action       string    `json:"action"`
	Target       ObjectRef `json:"target"`
	Diff         string    `json:"diff,omitempty"`
	DryRun       string    `json:"dryRun,omitempty"`
	Result       string    `json:"result"`
	Error        string    `json:"error,omitempty"`
	RollbackOf   string    `json:"rollbackOf,omitempty"`
	Rollbackable bool      `json:"rollbackable"`

	// Pre-change object: may hold secret env values, so it is never written to
	// the JSONL or shown in the UI. It is persisted (spec only) in the ops-state
	// Secret/0600 file so rollback survives a restart (ops_persist.go).
	before      map[string]interface{}
	loaded      bool   // read back from persisted state (untrusted snapshot, see restoreLoaded)
	fingerprint string // fixFingerprint of the applied proposal (persisted with the state)
}

func without(list []string, s string) []string {
	out := list[:0:0]
	for _, x := range list {
		if x != s {
			out = append(out, x)
		}
	}
	return out
}

type auditLog struct {
	mu       sync.Mutex
	path     string
	ring     []*AuditEntry
	onChange func() // persistence hook (debounced save); set once before use
}

// auditRing is how many entries are kept in memory and persisted; the oldest
// are evicted (the JSONL file keeps everything).
const auditRing = opsPersistMax

func newAuditLog(path string) *auditLog { return &auditLog{path: path} }

func (a *auditLog) writable() error {
	f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	return f.Close()
}

func (a *auditLog) append(e *AuditEntry) *AuditEntry {
	c, notify := a.appendLocked(e)
	if notify != nil {
		notify() // outside a.mu: the hook takes Ops.mu (lock order Ops.mu -> a.mu)
	}
	return c
}

func (a *auditLog) appendLocked(e *AuditEntry) (*AuditEntry, func()) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e.ID, e.TS = newID(), time.Now().UTC()
	if f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		w := bufio.NewWriter(f)
		b, _ := json.Marshal(e)
		w.Write(append(b, '\n'))
		w.Flush()
		f.Close()
	} else {
		log.Printf("[ops] audit write failed: %v", err)
	}
	a.ring = append(a.ring, e)
	if len(a.ring) > auditRing {
		a.ring = a.ring[len(a.ring)-auditRing:]
	}
	c := *e
	return &c, a.onChange
}

func (a *auditLog) list() []AuditEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]AuditEntry, 0, len(a.ring))
	for i := len(a.ring) - 1; i >= 0; i-- {
		out = append(out, *a.ring[i])
	}
	return out
}

func (a *auditLog) get(id string) *AuditEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, e := range a.ring {
		if e.ID == id {
			return e
		}
	}
	return nil
}
