package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	autoscalingv1 "k8s.io/api/autoscaling/v1"
	"k8s.io/client-go/kubernetes"
)

// DeleteResource deletes one object.
// DELETE /api/resource?kind=&namespace=&name=
func DeleteResource(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		kind := strings.ToLower(strings.TrimSpace(q.Get("kind")))
		ns := strings.TrimSpace(q.Get("namespace"))
		name := strings.TrimSpace(q.Get("name"))
		if kind == "" || name == "" {
			writeError(w, http.StatusBadRequest, "missing kind or name")
			return
		}
		if err := deleteByKind(r.Context(), client, kind, ns, name); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	}
}

func deleteByKind(ctx context.Context, client kubernetes.Interface, kind, ns, name string) error {
	opts := metav1.DeleteOptions{}
	switch kind {
	case "pod":
		return client.CoreV1().Pods(ns).Delete(ctx, name, opts)
	case "service":
		return client.CoreV1().Services(ns).Delete(ctx, name, opts)
	case "deployment":
		return client.AppsV1().Deployments(ns).Delete(ctx, name, opts)
	case "replicaset":
		return client.AppsV1().ReplicaSets(ns).Delete(ctx, name, opts)
	case "statefulset":
		return client.AppsV1().StatefulSets(ns).Delete(ctx, name, opts)
	case "daemonset":
		return client.AppsV1().DaemonSets(ns).Delete(ctx, name, opts)
	case "job":
		return client.BatchV1().Jobs(ns).Delete(ctx, name, opts)
	case "cronjob":
		return client.BatchV1().CronJobs(ns).Delete(ctx, name, opts)
	case "configmap":
		return client.CoreV1().ConfigMaps(ns).Delete(ctx, name, opts)
	case "secret":
		return client.CoreV1().Secrets(ns).Delete(ctx, name, opts)
	case "ingress":
		return client.NetworkingV1().Ingresses(ns).Delete(ctx, name, opts)
	case "persistentvolumeclaim":
		return client.CoreV1().PersistentVolumeClaims(ns).Delete(ctx, name, opts)
	case "persistentvolume":
		return client.CoreV1().PersistentVolumes().Delete(ctx, name, opts)
	case "horizontalpodautoscaler":
		return client.AutoscalingV2().HorizontalPodAutoscalers(ns).Delete(ctx, name, opts)
	default:
		return fmt.Errorf("unsupported kind %q", kind)
	}
}

type scaleRequest struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Replicas  int32  `json:"replicas"`
}

// ScaleResource sets the replica count on a scalable workload.
// POST /api/scale  {kind, namespace, name, replicas}
func ScaleResource(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req scaleRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if req.Name == "" {
			writeError(w, http.StatusBadRequest, "missing name")
			return
		}
		if req.Replicas < 0 {
			writeError(w, http.StatusBadRequest, "replicas must be >= 0")
			return
		}

		ctx := r.Context()
		kind := strings.ToLower(strings.TrimSpace(req.Kind))
		scale := &autoscalingv1.Scale{
			ObjectMeta: metav1.ObjectMeta{Name: req.Name, Namespace: req.Namespace},
			Spec:       autoscalingv1.ScaleSpec{Replicas: req.Replicas},
		}

		var err error
		switch kind {
		case "deployment":
			_, err = client.AppsV1().Deployments(req.Namespace).UpdateScale(ctx, req.Name, scale, metav1.UpdateOptions{})
		case "statefulset":
			_, err = client.AppsV1().StatefulSets(req.Namespace).UpdateScale(ctx, req.Name, scale, metav1.UpdateOptions{})
		case "replicaset":
			_, err = client.AppsV1().ReplicaSets(req.Namespace).UpdateScale(ctx, req.Name, scale, metav1.UpdateOptions{})
		default:
			writeError(w, http.StatusBadRequest, fmt.Sprintf("kind %q is not scalable", kind))
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "scaled"})
	}
}

type restartRequest struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// RestartResource triggers a rollout restart the same way kubectl does: it
// patches a timestamp annotation onto the pod template, forcing new pods.
// POST /api/restart  {kind, namespace, name}
func RestartResource(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req restartRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if req.Name == "" {
			writeError(w, http.StatusBadRequest, "missing name")
			return
		}

		patch := fmt.Sprintf(
			`{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":%q}}}}}`,
			time.Now().Format(time.RFC3339),
		)
		ctx := r.Context()
		kind := strings.ToLower(strings.TrimSpace(req.Kind))
		pt := types.StrategicMergePatchType
		b := []byte(patch)

		var err error
		switch kind {
		case "deployment":
			_, err = client.AppsV1().Deployments(req.Namespace).Patch(ctx, req.Name, pt, b, metav1.PatchOptions{})
		case "statefulset":
			_, err = client.AppsV1().StatefulSets(req.Namespace).Patch(ctx, req.Name, pt, b, metav1.PatchOptions{})
		case "daemonset":
			_, err = client.AppsV1().DaemonSets(req.Namespace).Patch(ctx, req.Name, pt, b, metav1.PatchOptions{})
		default:
			writeError(w, http.StatusBadRequest, fmt.Sprintf("kind %q cannot be restarted", kind))
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "restarted"})
	}
}
