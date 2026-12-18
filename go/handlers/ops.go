package handlers

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/silasschroeder/licht/go/config"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"
)

// ObjectRef names one Kubernetes object.
type ObjectRef struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// Incident is one detected failure, deduplicated per (kind, workload).
type Incident struct {
	ID                string    `json:"id"`
	Kind              string    `json:"kind"`
	Namespace         string    `json:"namespace"`
	Object            ObjectRef `json:"object"`
	Reason            string    `json:"reason"`
	Evidence          []string  `json:"evidence"` // sanitised
	Pods              []string  `json:"pods,omitempty"`
	Container         string    `json:"container,omitempty"`
	MissingConfigMaps []string  `json:"missingConfigMaps,omitempty"`
	FirstSeen         time.Time `json:"firstSeen"`
	LastSeen          time.Time `json:"lastSeen"`
	Status            string    `json:"status"` // open | resolved
}

// OpsSettings bounds what the agent may do. Defaults are the safe minimum.
type OpsSettings struct {
	AutoApplyNamespaces []string `json:"autoApplyNamespaces"`
	EnabledActions      []string `json:"enabledActions"` // subset of patch|create|delete
}

func defaultOpsSettings() OpsSettings {
	return OpsSettings{AutoApplyNamespaces: []string{}, EnabledActions: []string{"patch"}}
}

// Ops is the AI-ops agent: watcher, proposal store, settings and audit log.
type Ops struct {
	client kubernetes.Interface
	cfg    *config.Config
	w      opsWriter
	audit  *auditLog

	mu        sync.Mutex
	incidents map[string]*Incident
	proposals map[string]*Proposal
	settings  OpsSettings
	autoTried map[string]bool
	updatedAt time.Time
	logsFn    func(ns, pod, container string) string // tests only

	podLister interface {
		List(labels.Selector) ([]*corev1.Pod, error)
	}
	rsLister interface {
		List(labels.Selector) ([]*appsv1.ReplicaSet, error)
	}
	depLister interface {
		List(labels.Selector) ([]*appsv1.Deployment, error)
	}
}

func NewOps(client kubernetes.Interface, cfg *config.Config, w opsWriter) *Ops {
	return &Ops{
		client: client, cfg: cfg, w: w, audit: newAuditLog(cfg.AuditLog),
		incidents: map[string]*Incident{}, proposals: map[string]*Proposal{},
		settings: defaultOpsSettings(), autoTried: map[string]bool{},
	}
}

// Start runs informers for pods, replicasets and deployments and reconciles
// incidents on change (debounced) and every 15s. Blocks until ctx is done.
func (o *Ops) Start(ctx context.Context) {
	f := informers.NewSharedInformerFactory(o.client, 10*time.Minute)
	pods, rss, deps := f.Core().V1().Pods(), f.Apps().V1().ReplicaSets(), f.Apps().V1().Deployments()
	o.podLister, o.rsLister, o.depLister = pods.Lister(), rss.Lister(), deps.Lister()
	kick := make(chan struct{}, 1)
	h := cache.ResourceEventHandlerFuncs{
		AddFunc:    func(interface{}) { nudge(kick) },
		UpdateFunc: func(_, _ interface{}) { nudge(kick) },
		DeleteFunc: func(interface{}) { nudge(kick) },
	}
	for _, inf := range []cache.SharedIndexInformer{pods.Informer(), rss.Informer(), deps.Informer()} {
		_, _ = inf.AddEventHandler(h)
	}
	f.Start(ctx.Done())
	f.WaitForCacheSync(ctx.Done())
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		o.reconcileFromCache(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-kick:
			time.Sleep(time.Second) // debounce bursts of informer events
		}
	}
}

func nudge(c chan struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}

func (o *Ops) reconcileFromCache(ctx context.Context) {
	pods, _ := o.podLister.List(labels.Everything())
	rss, _ := o.rsLister.List(labels.Everything())
	deps, _ := o.depLister.List(labels.Everything())
	for _, inc := range o.reconcile(detectIncidents(pods, rss, deps)) {
		o.maybeAutoApply(ctx, inc)
	}
}

// reconcile merges a fresh detection pass into the store and returns copies
// of all open incidents (auto-apply checks each once per settings change).
func (o *Ops) reconcile(cur map[string]*Incident) []Incident {
	now := time.Now()
	o.mu.Lock()
	defer o.mu.Unlock()
	for id, inc := range cur {
		if old, ok := o.incidents[id]; ok {
			if old.Status != "open" {
				old.FirstSeen = now
			}
			old.LastSeen, old.Status, old.Reason, old.Evidence = now, "open", inc.Reason, inc.Evidence
			old.Pods, old.Container, old.MissingConfigMaps = inc.Pods, inc.Container, inc.MissingConfigMaps
			continue
		}
		inc.FirstSeen, inc.LastSeen, inc.Status = now, now, "open"
		o.incidents[id] = inc
	}
	var open []Incident
	for id, inc := range o.incidents {
		if _, ok := cur[id]; ok {
			open = append(open, *inc)
		} else if inc.Status == "open" {
			inc.Status = "resolved"
			delete(o.autoTried, id)
		} else if now.Sub(inc.LastSeen) > time.Hour {
			delete(o.incidents, id)
		}
	}
	o.updatedAt = now
	return open
}

var missingCMRe = regexp.MustCompile(`configmap "([a-z0-9.-]+)" not found`)

// detectIncidents is the pure detector: one pass over cached objects.
func detectIncidents(pods []*corev1.Pod, rss []*appsv1.ReplicaSet, deps []*appsv1.Deployment) map[string]*Incident {
	rsOwner := map[string]string{} // ns/rs -> deployment
	for _, rs := range rss {
		for _, ref := range rs.OwnerReferences {
			if ref.Kind == "Deployment" {
				rsOwner[rs.Namespace+"/"+rs.Name] = ref.Name
			}
		}
	}
	out := map[string]*Incident{}
	add := func(kind, ns string, obj ObjectRef, reason, container, evidence, pod string) {
		id := incidentID(kind, obj)
		inc, ok := out[id]
		if !ok {
			inc = &Incident{ID: id, Kind: kind, Namespace: ns, Object: obj, Reason: reason, Container: container}
			out[id] = inc
		}
		if pod != "" && len(inc.Pods) < 20 {
			inc.Pods = append(inc.Pods, pod)
		}
		if evidence != "" && len(inc.Evidence) < 5 {
			ev := truncate(redactText(evidence), 500)
			if !contains(inc.Evidence, ev) {
				inc.Evidence = append(inc.Evidence, ev)
			}
		}
		if m := missingCMRe.FindStringSubmatch(evidence); m != nil && !contains(inc.MissingConfigMaps, m[1]) {
			inc.MissingConfigMaps = append(inc.MissingConfigMaps, m[1])
		}
	}
	for _, p := range pods {
		kind, reason, container, evidence := detectPod(p)
		if kind == "" {
			continue
		}
		add(kind, p.Namespace, podOwner(p, rsOwner), reason, container, evidence, p.Name)
	}
	for _, d := range deps {
		for _, c := range d.Status.Conditions {
			if c.Type == appsv1.DeploymentProgressing && c.Status == corev1.ConditionFalse {
				container := "" // single-container workloads get a concrete target for the rules
				if cs := d.Spec.Template.Spec.Containers; len(cs) == 1 {
					container = cs[0].Name
				}
				add("RolloutFailed", d.Namespace, ObjectRef{"Deployment", d.Namespace, d.Name}, c.Reason, container, c.Message, "")
			}
		}
	}
	// A stuck rollout is usually the symptom of a pod-level problem on the same
	// workload; report the root cause once instead of twice.
	for id, inc := range out {
		if inc.Kind != "RolloutFailed" {
			continue
		}
		for _, other := range out {
			if other.Kind != "RolloutFailed" && other.Object == inc.Object {
				delete(out, id)
				break
			}
		}
	}
	return out
}

// detectPod classifies one pod. Returns empty kind when healthy.
func detectPod(p *corev1.Pod) (kind, reason, container, evidence string) {
	statuses := append(append([]corev1.ContainerStatus{}, p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...)
	for _, cs := range statuses {
		if t := cs.LastTerminationState.Terminated; t != nil && t.Reason == "OOMKilled" {
			return "OOMKilled", "OOMKilled", cs.Name, fmt.Sprintf("container %s OOMKilled (exit %d), restarts %d", cs.Name, t.ExitCode, cs.RestartCount)
		}
		if t := cs.State.Terminated; t != nil && t.Reason == "OOMKilled" {
			return "OOMKilled", "OOMKilled", cs.Name, fmt.Sprintf("container %s OOMKilled (exit %d)", cs.Name, t.ExitCode)
		}
		if w := cs.State.Waiting; w != nil {
			switch w.Reason {
			case "CrashLoopBackOff", "CreateContainerConfigError":
				return w.Reason, w.Reason, cs.Name, fmt.Sprintf("container %s: %s: %s (restarts %d)", cs.Name, w.Reason, w.Message, cs.RestartCount)
			case "ImagePullBackOff", "ErrImagePull", "InvalidImageName":
				return "ImagePullBackOff", w.Reason, cs.Name, fmt.Sprintf("container %s image %s: %s", cs.Name, cs.Image, w.Message)
			}
		}
		// Newer kubelets can report the back-off period as Terminated (reason
		// Error) instead of Waiting/CrashLoopBackOff; a terminated container
		// that has already been restarted is the same crash loop.
		if t := cs.State.Terminated; t != nil && cs.RestartCount > 0 && p.Spec.RestartPolicy != corev1.RestartPolicyNever {
			return "CrashLoopBackOff", "CrashLoopBackOff", cs.Name, fmt.Sprintf("container %s: exited %s (code %d) and keeps restarting (restarts %d)", cs.Name, t.Reason, t.ExitCode, cs.RestartCount)
		}
		if cs.State.Running != nil && !cs.Ready && cs.RestartCount > 0 {
			return "ProbeFailing", "NotReadyWithRestarts", cs.Name, fmt.Sprintf("container %s running but not ready, restarts %d", cs.Name, cs.RestartCount)
		}
	}
	if p.Status.Phase == corev1.PodPending {
		for _, c := range p.Status.Conditions {
			if c.Type == corev1.PodScheduled && c.Status == corev1.ConditionFalse && c.Reason == corev1.PodReasonUnschedulable {
				name := ""
				if len(p.Spec.Containers) > 0 {
					name = p.Spec.Containers[0].Name
				}
				return "Unschedulable", c.Reason, name, c.Message
			}
		}
	}
	return "", "", "", ""
}

func podOwner(p *corev1.Pod, rsOwner map[string]string) ObjectRef {
	for _, ref := range p.OwnerReferences {
		if ref.Controller == nil || !*ref.Controller {
			continue
		}
		if ref.Kind == "ReplicaSet" {
			if d, ok := rsOwner[p.Namespace+"/"+ref.Name]; ok {
				return ObjectRef{"Deployment", p.Namespace, d}
			}
		}
		return ObjectRef{ref.Kind, p.Namespace, ref.Name}
	}
	return ObjectRef{"Pod", p.Namespace, p.Name}
}

func incidentID(kind string, o ObjectRef) string {
	h := sha1.Sum([]byte(kind + "|" + o.Kind + "|" + o.Namespace + "|" + o.Name))
	return hex.EncodeToString(h[:6])
}

func (o *Ops) getSettings() OpsSettings {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.settings
}

func (o *Ops) incident(id string) *Incident {
	o.mu.Lock()
	defer o.mu.Unlock()
	if inc, ok := o.incidents[id]; ok {
		c := *inc
		return &c
	}
	return nil
}

func (o *Ops) maybeAutoApply(ctx context.Context, inc Incident) {
	s := o.getSettings()
	o.mu.Lock()
	tried := o.autoTried[inc.ID]
	o.autoTried[inc.ID] = true
	o.mu.Unlock()
	if tried || !contains(s.AutoApplyNamespaces, inc.Namespace) {
		return
	}
	p, err := o.diagnose(ctx, inc.ID)
	if err != nil || p.Status != "proposed" {
		return // blocked / failed proposals always wait for a human
	}
	if why := autoApplyBlocker(p); why != "" {
		log.Printf("[ops] not auto-applying %s: %s", p.ID, why)
		return
	}
	if _, err := o.apply(ctx, p.ID, "agent-auto"); err != nil {
		log.Printf("[ops] auto-apply %s failed: %v", p.ID, err)
	}
}

var probeTiming = map[string]struct{}{"initialDelaySeconds": {}, "periodSeconds": {}, "timeoutSeconds": {}, "failureThreshold": {}, "successThreshold": {}}

// autoApplyBlocker explains why a validated proposal still needs a human.
// Model output is shaped by untrusted cluster data, so a model-sourced change
// is only auto-applied when it cannot introduce new code or config: container
// resources/probes and replicas. Image, command, args, env and scheduling
// changes, creates and deletes from the model always wait for approval.
// Deterministic rule proposals (Source "rules") are server-built from typed
// fields and may auto-apply patch/create.
func autoApplyBlocker(p *Proposal) string {
	if p.Action == "delete" || p.Action == "restore" {
		return p.Action + " always needs approval"
	}
	if p.Source == "rules" {
		if p.Action == "patch" || p.Action == "create" {
			return ""
		}
		return "nothing to apply"
	}
	if p.Action != "patch" {
		return "model-proposed " + p.Action + " needs approval"
	}
	var patch map[string]interface{}
	if err := json.Unmarshal(p.Patch, &patch); err != nil {
		return "unreadable patch"
	}
	for k, v := range patch {
		if k != "spec" {
			return "patch touches " + k
		}
		spec, _ := v.(map[string]interface{})
		for sk, sv := range spec {
			switch sk {
			case "replicas":
			case "template":
				tpl, _ := sv.(map[string]interface{})
				for tk, tv := range tpl {
					ps, _ := tv.(map[string]interface{})
					if tk != "spec" || ps == nil {
						return "patch touches template." + tk
					}
					for pk, pv := range ps {
						if pk != "containers" {
							return "patch touches " + pk
						}
						list, _ := pv.([]interface{})
						for _, c := range list {
							cm, _ := c.(map[string]interface{})
							for ck := range cm {
								switch ck {
								case "name", "resources":
								case "livenessProbe", "readinessProbe", "startupProbe":
									// timing only; a new handler (path/port) needs a human
									pr, _ := cm[ck].(map[string]interface{})
									for pk := range pr {
										if _, ok := probeTiming[pk]; !ok {
											return "model-proposed probe " + pk + " change needs approval"
										}
									}
								default:
									return "model-proposed change to container " + ck + " needs approval"
								}
							}
						}
					}
				}
			default:
				return "patch touches spec." + sk
			}
		}
	}
	return ""
}

// ---- HTTP ----

// Register mounts the /api/ops endpoints on a mux-compatible router.
func (o *Ops) Register(handle func(path string, h http.HandlerFunc, methods ...string)) {
	handle("/ops/incidents", o.handleIncidents, "GET")
	handle("/ops/diagnose", o.handleDiagnose, "POST")
	handle("/ops/apply", o.handleApply, "POST")
	handle("/ops/reject", o.handleReject, "POST")
	handle("/ops/rollback", o.handleRollback, "POST")
	handle("/ops/audit", o.handleAudit, "GET")
	handle("/ops/settings", o.handleGetSettings, "GET")
	handle("/ops/settings", o.handlePutSettings, "PUT")
}

func (o *Ops) handleIncidents(w http.ResponseWriter, r *http.Request) {
	o.mu.Lock()
	list := make([]Incident, 0, len(o.incidents))
	for _, inc := range o.incidents {
		list = append(list, *inc)
	}
	updated := o.updatedAt
	o.mu.Unlock()
	sort.Slice(list, func(i, j int) bool {
		if list[i].Status != list[j].Status {
			return list[i].Status == "open"
		}
		if !list[i].FirstSeen.Equal(list[j].FirstSeen) {
			return list[i].FirstSeen.After(list[j].FirstSeen)
		}
		a, b := list[i].Object, list[j].Object
		if a.Namespace+"/"+a.Name != b.Namespace+"/"+b.Name {
			return a.Namespace+"/"+a.Name < b.Namespace+"/"+b.Name
		}
		return list[i].Kind < list[j].Kind
	})
	writeJSON(w, http.StatusOK, map[string]interface{}{"incidents": list, "updatedAt": updated})
}

// decodeOpsBody enforces JSON content type (forces a CORS preflight, so a
// cross-site form cannot trigger writes) and a small body limit.
func decodeOpsBody(w http.ResponseWriter, r *http.Request, v interface{}) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return false
	}
	return true
}

func (o *Ops) handleDiagnose(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IncidentID string `json:"incidentId"`
	}
	if !decodeOpsBody(w, r, &req) {
		return
	}
	p, err := o.diagnose(r.Context(), req.IncidentID)
	if err != nil {
		writeError(w, statusFor(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (o *Ops) handleApply(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProposalID string `json:"proposalId"`
	}
	if !decodeOpsBody(w, r, &req) {
		return
	}
	e, err := o.apply(r.Context(), req.ProposalID, "user")
	if err != nil {
		writeJSON(w, statusFor(err), map[string]interface{}{"message": err.Error(), "audit": e})
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (o *Ops) handleReject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProposalID string `json:"proposalId"`
	}
	if !decodeOpsBody(w, r, &req) {
		return
	}
	o.mu.Lock()
	p, ok := o.proposals[req.ProposalID]
	if ok && p.Status == "proposed" {
		p.Status = "rejected"
	}
	o.mu.Unlock()
	if !ok {
		writeError(w, http.StatusNotFound, "proposal not found")
		return
	}
	e := o.audit.append(&AuditEntry{Actor: "user", IncidentID: p.IncidentID, ProposalID: p.ID, Action: "reject", Target: p.Target, Diff: p.Diff, Result: "rejected"})
	writeJSON(w, http.StatusOK, e)
}

func (o *Ops) handleRollback(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AuditID string `json:"auditId"`
	}
	if !decodeOpsBody(w, r, &req) {
		return
	}
	p, err := o.rollback(r.Context(), req.AuditID)
	if err != nil {
		writeError(w, statusFor(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (o *Ops) handleAudit(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]interface{}{"entries": o.audit.list()})
}

func (o *Ops) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, o.getSettings())
}

func (o *Ops) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var s OpsSettings
	if !decodeOpsBody(w, r, &s) {
		return
	}
	if s.AutoApplyNamespaces == nil {
		s.AutoApplyNamespaces = []string{}
	}
	if s.EnabledActions == nil {
		s.EnabledActions = []string{}
	}
	if len(s.AutoApplyNamespaces) > 50 {
		writeError(w, http.StatusBadRequest, "at most 50 namespaces")
		return
	}
	for _, ns := range s.AutoApplyNamespaces {
		if errs := validation.IsDNS1123Label(ns); len(errs) > 0 {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid namespace %q", ns))
			return
		}
	}
	for _, a := range s.EnabledActions {
		if a != "patch" && a != "create" && a != "delete" {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown action %q", a))
			return
		}
	}
	o.mu.Lock()
	o.settings = s
	o.autoTried = map[string]bool{} // re-evaluate open incidents under the new settings
	o.mu.Unlock()
	o.audit.append(&AuditEntry{Actor: "user", Action: "settings", Result: fmt.Sprintf("autoApply=%v enabled=%v", s.AutoApplyNamespaces, s.EnabledActions)})
	writeJSON(w, http.StatusOK, s)
}

// opsError carries an HTTP status with a message.
type opsError struct {
	code int
	msg  string
}

func (e *opsError) Error() string { return e.msg }

func errf(code int, format string, a ...interface{}) error {
	return &opsError{code, fmt.Sprintf(format, a...)}
}

func statusFor(err error) int {
	var oe *opsError
	if errors.As(err, &oe) {
		return oe.code
	}
	return http.StatusBadGateway
}
