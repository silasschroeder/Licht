package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

const revisionAnnotation = "deployment.kubernetes.io/revision"

// RevisionInfo is one entry of a Deployment's rollout history.
type RevisionInfo struct {
	Revision  int64    `json:"revision"`
	Name      string   `json:"name"` // ReplicaSet name
	Images    []string `json:"images"`
	Age       string   `json:"age"`
	CreatedAt string   `json:"createdAt"`
	Replicas  int32    `json:"replicas"`
	Current   bool     `json:"current"`
}

// deploymentRevisions returns the Deployment and its owned ReplicaSets that
// carry a revision annotation, newest revision first.
func deploymentRevisions(ctx context.Context, client kubernetes.Interface, ns, name string) (*appsv1.Deployment, []appsv1.ReplicaSet, error) {
	dep, err := client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, nil, err
	}
	sel := ""
	if dep.Spec.Selector != nil {
		sel = metav1.FormatLabelSelector(dep.Spec.Selector)
	}
	list, err := client.AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{LabelSelector: sel})
	if err != nil {
		return nil, nil, err
	}
	var out []appsv1.ReplicaSet
	for _, rs := range list.Items {
		if !metav1.IsControlledBy(&rs, dep) {
			continue
		}
		if _, err := strconv.ParseInt(rs.Annotations[revisionAnnotation], 10, 64); err != nil {
			continue
		}
		out = append(out, rs)
	}
	rev := func(rs appsv1.ReplicaSet) int64 {
		n, _ := strconv.ParseInt(rs.Annotations[revisionAnnotation], 10, 64)
		return n
	}
	sort.Slice(out, func(i, j int) bool { return rev(out[i]) > rev(out[j]) })
	return dep, out, nil
}

// RolloutHistory lists a Deployment's revisions.
// GET /api/rollout/history?namespace=&name=
func RolloutHistory(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		ns, name := strings.TrimSpace(q.Get("namespace")), strings.TrimSpace(q.Get("name"))
		if ns == "" {
			ns = strings.TrimSpace(q.Get("ns"))
		}
		if ns == "" || name == "" {
			writeError(w, http.StatusBadRequest, "missing namespace or name")
			return
		}
		dep, rss, err := deploymentRevisions(r.Context(), client, ns, name)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		cur := dep.Annotations[revisionAnnotation]
		out := make([]RevisionInfo, 0, len(rss))
		for _, rs := range rss {
			n, _ := strconv.ParseInt(rs.Annotations[revisionAnnotation], 10, 64)
			images := []string{}
			for _, c := range rs.Spec.Template.Spec.Containers {
				images = append(images, c.Image)
			}
			var replicas int32
			if rs.Spec.Replicas != nil {
				replicas = *rs.Spec.Replicas
			}
			out = append(out, RevisionInfo{
				Revision:  n,
				Name:      rs.Name,
				Images:    images,
				Age:       calculateAge(rs.CreationTimestamp.Time),
				CreatedAt: rs.CreationTimestamp.Format("2006-01-02T15:04:05Z07:00"),
				Replicas:  replicas,
				Current:   strconv.FormatInt(n, 10) == cur,
			})
		}
		writeJSON(w, http.StatusOK, out)
	}
}

type rollbackRequest struct {
	Namespace string `json:"ns"`
	NS        string `json:"namespace"` // alias, matches the other action endpoints
	Name      string `json:"name"`
	Revision  int64  `json:"revision"`
}

// RollbackDeployment restores a Deployment's pod template from an earlier
// revision's ReplicaSet (what `kubectl rollout undo --to-revision` does).
// The patch is validated server-side with a dry run before being applied.
// POST /api/rollback {ns, name, revision}
func RollbackDeployment(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req rollbackRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if req.Namespace == "" {
			req.Namespace = req.NS
		}
		if req.Namespace == "" || req.Name == "" || req.Revision < 1 {
			writeError(w, http.StatusBadRequest, "ns, name and revision (>=1) are required")
			return
		}
		ctx := r.Context()
		dep, rss, err := deploymentRevisions(ctx, client, req.Namespace, req.Name)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		if dep.Annotations[revisionAnnotation] == strconv.FormatInt(req.Revision, 10) {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("deployment is already at revision %d", req.Revision))
			return
		}
		var target *appsv1.ReplicaSet
		for i := range rss {
			if rss[i].Annotations[revisionAnnotation] == strconv.FormatInt(req.Revision, 10) {
				target = &rss[i]
			}
		}
		if target == nil {
			writeError(w, http.StatusNotFound, fmt.Sprintf("revision %d not found", req.Revision))
			return
		}
		tpl := target.Spec.Template.DeepCopy()
		delete(tpl.Labels, appsv1.DefaultDeploymentUniqueLabelKey) // pod-template-hash, re-added by the controller
		tplJSON, err := json.Marshal(tpl)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		patch := []byte(`[{"op":"replace","path":"/spec/template","value":` + string(tplJSON) + `}]`)

		deps := client.AppsV1().Deployments(req.Namespace)
		if _, err := deps.Patch(ctx, req.Name, types.JSONPatchType, patch, metav1.PatchOptions{DryRun: []string{metav1.DryRunAll}}); err != nil {
			writeError(w, http.StatusBadRequest, "dry-run failed: "+err.Error())
			return
		}
		if _, err := deps.Patch(ctx, req.Name, types.JSONPatchType, patch, metav1.PatchOptions{}); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"status": "rolled back", "revision": req.Revision})
	}
}
