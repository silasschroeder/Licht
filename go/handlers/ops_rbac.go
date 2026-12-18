package handlers

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
)

// The agent's writes are capped three ways; all must allow a verb:
//  1. the user's ops settings (EnabledActions; checked in validateProposal),
//  2. the deployment's verb ceiling (OPS_VERBS, Helm ops.verbs; none when
//     READ_ONLY), and
//  3. what Licht's ServiceAccount can really do, asked of the API server with
//     a SelfSubjectAccessReview for the exact verb/resource/namespace.
//
// The check runs when a proposal is built (a denied one is "blocked" and can
// never be approved) and again in apply, the single write path for both the
// human approval and auto-apply. Errors fail closed.

// agentWriteVerbs are all verbs the agent can use (the ceiling when unset).
var agentWriteVerbs = []string{"patch", "create", "update", "delete"}

const rbacCacheTTL = 30 * time.Second

// accessReviewer answers "may Licht's ServiceAccount do verb on gvr in ns?".
type accessReviewer interface {
	allowed(ctx context.Context, verb string, gvr schema.GroupVersionResource, ns string) (bool, string)
}

// ssarCache asks the API server with SelfSubjectAccessReviews and caches each
// answer for rbacCacheTTL, keyed by verb/group/resource/namespace. Failed
// reviews are not cached and count as denied.
type ssarCache struct {
	client kubernetes.Interface
	ttl    time.Duration
	now    func() time.Time

	mu      sync.Mutex
	entries map[string]ssarEntry
}

type ssarEntry struct {
	allowed bool
	reason  string
	at      time.Time
}

func newSSARCache(c kubernetes.Interface) *ssarCache {
	return &ssarCache{client: c, ttl: rbacCacheTTL, now: time.Now, entries: map[string]ssarEntry{}}
}

func (c *ssarCache) allowed(ctx context.Context, verb string, gvr schema.GroupVersionResource, ns string) (bool, string) {
	key := verb + "|" + gvr.Group + "|" + gvr.Resource + "|" + ns
	c.mu.Lock()
	e, ok := c.entries[key]
	c.mu.Unlock()
	if ok && c.now().Sub(e.at) < c.ttl {
		return e.allowed, e.reason
	}
	if c.client == nil {
		return false, "no cluster connection to check RBAC"
	}
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	res, err := c.client.AuthorizationV1().SelfSubjectAccessReviews().Create(rctx, &authv1.SelfSubjectAccessReview{
		Spec: authv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &authv1.ResourceAttributes{
			Namespace: ns, Verb: verb, Group: gvr.Group, Resource: gvr.Resource,
		}},
	}, metav1.CreateOptions{})
	if err != nil {
		return false, "access review failed: " + truncate(redactText(err.Error()), 200)
	}
	e = ssarEntry{allowed: res.Status.Allowed && !res.Status.Denied, at: c.now()}
	if !e.allowed {
		e.reason = truncate(redactText(res.Status.Reason), 200)
	}
	c.mu.Lock()
	if len(c.entries) > 1024 { // bound memory; namespaces are user-controlled
		c.entries = map[string]ssarEntry{}
	}
	c.entries[key] = e
	c.mu.Unlock()
	return e.allowed, e.reason
}

// agentVerb is the Kubernetes verb the write for p uses ("" = no write).
func agentVerb(p *Proposal) string {
	switch p.Action {
	case "patch", "create", "delete":
		return p.Action
	case "restore":
		if p.restore == nil {
			return "delete" // undo of a create
		}
		return "update"
	}
	return ""
}

// verbCeiling is the set of verbs this deployment grants the agent.
func (o *Ops) verbCeiling() []string {
	if o.cfg == nil || o.cfg.ReadOnly {
		return []string{}
	}
	if o.cfg.OpsVerbs == nil {
		return agentWriteVerbs
	}
	return o.cfg.OpsVerbs
}

// rbacBlock explains why the agent may not perform p's write, or "".
func (o *Ops) rbacBlock(ctx context.Context, p *Proposal) string {
	verb := agentVerb(p)
	if verb == "" {
		return ""
	}
	gvr, ok := opsKinds[strings.ToLower(p.Target.Kind)]
	if !ok {
		return fmt.Sprintf("not permitted by RBAC: kind %q is not managed by the agent", p.Target.Kind)
	}
	if !contains(o.verbCeiling(), verb) {
		return fmt.Sprintf("not permitted by RBAC: verb %q is not granted to the agent (ops.verbs / OPS_VERBS)", verb)
	}
	if ok, reason := o.access.allowed(ctx, verb, gvr, p.Target.Namespace); !ok {
		msg := fmt.Sprintf("not permitted by RBAC: the ServiceAccount cannot %s %s in namespace %q", verb, resourceLabel(gvr), p.Target.Namespace)
		if reason != "" {
			msg += " (" + reason + ")"
		}
		return msg
	}
	return ""
}

func resourceLabel(gvr schema.GroupVersionResource) string {
	if gvr.Group == "" {
		return gvr.Resource
	}
	return gvr.Resource + "." + gvr.Group
}

// AgentPermission is one row of the agent's effective permissions: an agent
// action on a kind, and whether each cap allows it. RBAC is checked
// cluster-wide here; proposals are re-checked for their exact namespace.
type AgentPermission struct {
	Action    string `json:"action"` // patch | create | delete | restore
	Verb      string `json:"verb"`
	Kind      string `json:"kind"`
	Enabled   bool   `json:"enabled"` // user setting (restore: always)
	Granted   bool   `json:"granted"` // deployment verb ceiling (ops.verbs)
	RBAC      bool   `json:"rbac"`    // ServiceAccount may (SelfSubjectAccessReview)
	Effective bool   `json:"effective"`
	Reason    string `json:"reason,omitempty"`
}

// agentPermissionMatrix lists the action/kind pairs the validator allows.
var agentPermissionMatrix = []struct{ action, verb, kind string }{
	{"patch", "patch", "deployment"}, {"patch", "patch", "statefulset"}, {"patch", "patch", "daemonset"},
	{"create", "create", "configmap"},
	{"delete", "delete", "pod"},
	{"restore", "update", "deployment"}, {"restore", "update", "statefulset"}, {"restore", "update", "daemonset"},
	{"restore", "update", "configmap"},
}

func (o *Ops) permissions(ctx context.Context, s OpsSettings) []AgentPermission {
	ceiling := o.verbCeiling()
	out := make([]AgentPermission, 0, len(agentPermissionMatrix))
	for _, m := range agentPermissionMatrix {
		p := AgentPermission{Action: m.action, Verb: m.verb, Kind: m.kind}
		p.Enabled = m.action == "restore" || contains(s.EnabledActions, m.action)
		p.Granted = contains(ceiling, m.verb)
		reason := ""
		if p.Granted { // no point asking the API server for a verb we will never use
			p.RBAC, reason = o.access.allowed(ctx, m.verb, opsKinds[m.kind], "")
		}
		p.Effective = p.Enabled && p.Granted && p.RBAC
		switch {
		case !p.Granted:
			p.Reason = "verb not in ops.verbs"
		case !p.RBAC:
			p.Reason = "not permitted by RBAC"
			if reason != "" {
				p.Reason += ": " + reason
			}
		case !p.Enabled:
			p.Reason = "disabled in settings"
		}
		out = append(out, p)
	}
	return out
}

// opsSettingsView is the GET/PUT /api/ops/settings response: the settings
// plus the effective permissions they result in.
type opsSettingsView struct {
	OpsSettings
	VerbCeiling []string          `json:"verbCeiling"`
	Permissions []AgentPermission `json:"permissions"`
	Persistence *PersistStatus    `json:"persistence,omitempty"`
}

func (o *Ops) settingsView(ctx context.Context, s OpsSettings) opsSettingsView {
	return opsSettingsView{OpsSettings: s, VerbCeiling: o.verbCeiling(), Permissions: o.permissions(ctx, s), Persistence: o.persistStatus()}
}
