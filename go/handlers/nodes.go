package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"sort"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/validation/path"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

const (
	// maxDrainPods bounds one drain request (each pod is one API call).
	maxDrainPods = 500
	maxBodyBytes = 4 << 10
	mirrorPodAnn = "kubernetes.io/config.mirror"
)

type cordonRequest struct {
	Name   string `json:"name"`
	Cordon bool   `json:"cordon"`
	DryRun bool   `json:"dryRun"`
}

type drainRequest struct {
	Name               string `json:"name"`
	DryRun             bool   `json:"dryRun"`
	GracePeriodSeconds *int64 `json:"gracePeriodSeconds,omitempty"`
}

// DrainPod is one pod's line in a drain plan or result.
type DrainPod struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	// Status: "would-evict" (dry-run, accepted), "evicted", "blocked" (a
	// PodDisruptionBudget refuses right now), "error", or "skipped".
	Status  string `json:"status"`
	Message string `json:"message,omitempty"`
}

// DrainResult is returned by POST /api/nodes/drain.
type DrainResult struct {
	Node     string     `json:"node"`
	DryRun   bool       `json:"dryRun"`
	Cordoned bool       `json:"cordoned"`
	Evict    []DrainPod `json:"evict"`
	Skipped  []DrainPod `json:"skipped"`
	Warnings []string   `json:"warnings"`
	Blocked  int        `json:"blocked"`
}

func isControlPlane(n *corev1.Node) bool {
	_, cp := n.Labels["node-role.kubernetes.io/control-plane"]
	_, master := n.Labels["node-role.kubernetes.io/master"]
	return cp || master
}

// decodeBody reads a small JSON body. It insists on Content-Type
// application/json: a cross-site page can send a text/plain POST without a CORS
// preflight, so without this check any web page the operator visits could
// cordon or drain nodes through an exposed Licht. application/json from another
// origin triggers a preflight, which the server never approves.
func decodeBody(w http.ResponseWriter, r *http.Request, v interface{}) bool {
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return false
	}
	return true
}

// validNodeName rejects empty names and names that are not a single URL path
// segment (e.g. "../x") with a 400 instead of letting client-go fail with a 500.
func validNodeName(w http.ResponseWriter, name string) bool {
	if name == "" {
		writeError(w, http.StatusBadRequest, "missing name")
		return false
	}
	if msgs := path.IsValidPathSegmentName(name); len(msgs) > 0 {
		writeError(w, http.StatusBadRequest, "invalid node name: "+msgs[0])
		return false
	}
	return true
}

func setUnschedulable(ctx context.Context, client kubernetes.Interface, name string, v, dry bool) error {
	patch := []byte(fmt.Sprintf(`{"spec":{"unschedulable":%t}}`, v))
	opts := metav1.PatchOptions{}
	if dry {
		opts.DryRun = []string{metav1.DryRunAll}
	}
	_, err := client.CoreV1().Nodes().Patch(ctx, name, types.StrategicMergePatchType, patch, opts)
	return err
}

// CordonNode marks a node unschedulable (or schedulable again).
// POST /api/nodes/cordon  {name, cordon, dryRun?}
// Needs RBAC: nodes patch.
func CordonNode(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req cordonRequest
		if !decodeBody(w, r, &req) {
			return
		}
		if !validNodeName(w, req.Name) {
			return
		}
		ctx := r.Context()
		if _, err := client.CoreV1().Nodes().Get(ctx, req.Name, metav1.GetOptions{}); err != nil {
			code := http.StatusInternalServerError
			if apierrors.IsNotFound(err) {
				code = http.StatusNotFound
			}
			writeError(w, code, err.Error())
			return
		}
		// Always validate server-side first, then apply (unless this is a dry run).
		if err := setUnschedulable(ctx, client, req.Name, req.Cordon, true); err != nil {
			writeError(w, http.StatusBadRequest, "dry-run failed: "+err.Error())
			return
		}
		if !req.DryRun {
			if err := setUnschedulable(ctx, client, req.Name, req.Cordon, false); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"node": req.Name, "unschedulable": req.Cordon, "dryRun": req.DryRun,
		})
	}
}

// planDrain splits the pods on a node into those to evict and those skipped
// (with the reason), following kubectl drain's defaults: DaemonSet pods and
// mirror pods are left alone, finished pods are ignored, and unmanaged pods
// (no controller to recreate them) are skipped rather than destroyed.
func planDrain(pods []corev1.Pod) (evict []corev1.Pod, skipped []DrainPod, warnings []string) {
	for i := range pods {
		p := pods[i]
		skip := func(reason string) {
			skipped = append(skipped, DrainPod{Namespace: p.Namespace, Name: p.Name, Status: "skipped", Message: reason})
		}
		var ctrl *metav1.OwnerReference
		for j := range p.OwnerReferences {
			if p.OwnerReferences[j].Controller != nil && *p.OwnerReferences[j].Controller {
				ctrl = &p.OwnerReferences[j]
			}
		}
		switch {
		case p.Annotations[mirrorPodAnn] != "":
			skip("mirror (static) pod")
		case ctrl != nil && ctrl.Kind == "DaemonSet":
			skip("managed by a DaemonSet")
		case p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed:
			skip("already finished")
		case p.DeletionTimestamp != nil:
			skip("already terminating")
		case ctrl == nil:
			skip("not managed by a controller; it would not be recreated")
		default:
			evict = append(evict, p)
			for _, v := range p.Spec.Volumes {
				if v.EmptyDir != nil {
					warnings = append(warnings, fmt.Sprintf("%s/%s uses emptyDir: its local data is lost on eviction", p.Namespace, p.Name))
					break
				}
			}
		}
	}
	sort.Slice(skipped, func(i, j int) bool {
		return skipped[i].Namespace+skipped[i].Name < skipped[j].Namespace+skipped[j].Name
	})
	return
}

// DrainNode cordons a node and evicts its pods through the Eviction API, so
// PodDisruptionBudgets are honoured. With dryRun it changes nothing: the cordon
// patch and every eviction are sent with dryRun=All and the result is the plan.
// POST /api/nodes/drain  {name, dryRun?, gracePeriodSeconds?}
// Needs RBAC: nodes patch, pods list, pods/eviction create.
// Control-plane nodes are refused.
func DrainNode(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req drainRequest
		if !decodeBody(w, r, &req) {
			return
		}
		if !validNodeName(w, req.Name) {
			return
		}
		if g := req.GracePeriodSeconds; g != nil && (*g < 0 || *g > 3600) {
			writeError(w, http.StatusBadRequest, "gracePeriodSeconds must be 0..3600")
			return
		}
		ctx := r.Context()
		node, err := client.CoreV1().Nodes().Get(ctx, req.Name, metav1.GetOptions{})
		if err != nil {
			code := http.StatusInternalServerError
			if apierrors.IsNotFound(err) {
				code = http.StatusNotFound
			}
			writeError(w, code, err.Error())
			return
		}
		if isControlPlane(node) {
			writeError(w, http.StatusBadRequest, "refusing to drain a control-plane node")
			return
		}

		list, err := client.CoreV1().Pods("").List(ctx, metav1.ListOptions{
			FieldSelector: fields.OneTermEqualSelector("spec.nodeName", req.Name).String(),
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		// The field selector already narrows this; re-check so a pod from another
		// node can never be evicted by a selector mishap.
		onNode := list.Items[:0:0]
		for _, p := range list.Items {
			if p.Spec.NodeName == req.Name {
				onNode = append(onNode, p)
			}
		}
		evictPods, skipped, warnings := planDrain(onNode)
		if len(evictPods) > maxDrainPods {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("node has %d evictable pods; limit is %d", len(evictPods), maxDrainPods))
			return
		}

		if err := setUnschedulable(ctx, client, req.Name, true, true); err != nil {
			writeError(w, http.StatusBadRequest, "dry-run failed: "+err.Error())
			return
		}
		res := DrainResult{Node: req.Name, DryRun: req.DryRun, Skipped: skipped, Warnings: warnings, Evict: []DrainPod{}}
		if res.Skipped == nil {
			res.Skipped = []DrainPod{}
		}
		if res.Warnings == nil {
			res.Warnings = []string{}
		}
		if !req.DryRun {
			if err := setUnschedulable(ctx, client, req.Name, true, false); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			res.Cordoned = true
		}

		for i := range evictPods {
			p := &evictPods[i]
			ev := &policyv1.Eviction{ObjectMeta: metav1.ObjectMeta{Name: p.Name, Namespace: p.Namespace}}
			ev.DeleteOptions = &metav1.DeleteOptions{GracePeriodSeconds: req.GracePeriodSeconds}
			if req.DryRun {
				ev.DeleteOptions.DryRun = []string{metav1.DryRunAll}
			}
			line := DrainPod{Namespace: p.Namespace, Name: p.Name, Status: "evicted"}
			if req.DryRun {
				line.Status = "would-evict"
			}
			switch err := client.CoreV1().Pods(p.Namespace).EvictV1(ctx, ev); {
			case err == nil:
			case apierrors.IsNotFound(err):
				line.Status, line.Message = "evicted", "already gone"
			case apierrors.IsTooManyRequests(err):
				line.Status, line.Message = "blocked", "a PodDisruptionBudget does not allow this eviction right now"
				res.Blocked++
			default:
				line.Status, line.Message = "error", err.Error()
			}
			res.Evict = append(res.Evict, line)
		}
		writeJSON(w, http.StatusOK, res)
	}
}
