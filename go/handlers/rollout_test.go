package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func rolloutFixture() *fake.Clientset {
	sel := &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}
	tpl := func(image string, hash bool) corev1.PodTemplateSpec {
		l := map[string]string{"app": "web"}
		if hash {
			l["pod-template-hash"] = "abc"
		}
		return corev1.PodTemplateSpec{
			ObjectMeta: metav1.ObjectMeta{Labels: l},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "web", Image: image}}},
		}
	}
	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "d", UID: "u1", Annotations: map[string]string{revisionAnnotation: "2"}},
		Spec:       appsv1.DeploymentSpec{Selector: sel, Template: tpl("web:v2", false)},
	}
	own := []metav1.OwnerReference{*metav1.NewControllerRef(dep, appsv1.SchemeGroupVersion.WithKind("Deployment"))}
	rs := func(name, rev, image string, age time.Duration) *appsv1.ReplicaSet {
		return &appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name: name, Namespace: "d", Labels: map[string]string{"app": "web"}, OwnerReferences: own,
				Annotations:       map[string]string{revisionAnnotation: rev},
				CreationTimestamp: metav1.NewTime(time.Now().Add(-age)),
			},
			Spec: appsv1.ReplicaSetSpec{Selector: sel, Template: tpl(image, true)},
		}
	}
	stray := rs("stray", "9", "other:v9", time.Hour)
	stray.OwnerReferences = nil // not owned by the deployment
	return fake.NewSimpleClientset(dep, rs("web-1", "1", "web:v1", 2*time.Hour), rs("web-2", "2", "web:v2", time.Hour), stray)
}

func TestRolloutHistory(t *testing.T) {
	rec := httptest.NewRecorder()
	RolloutHistory(rolloutFixture())(rec, httptest.NewRequest("GET", "/api/rollout/history?ns=d&name=web", nil))
	if rec.Code != 200 {
		t.Fatalf("code=%d %s", rec.Code, rec.Body.String())
	}
	var got []RevisionInfo
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if len(got) != 2 || got[0].Revision != 2 || !got[0].Current || got[1].Revision != 1 || got[1].Current ||
		got[1].Images[0] != "web:v1" || got[1].Age != "2h" {
		t.Fatalf("history=%+v", got)
	}
}

func TestRolloutHistoryMissingParams(t *testing.T) {
	rec := httptest.NewRecorder()
	RolloutHistory(rolloutFixture())(rec, httptest.NewRequest("GET", "/api/rollout/history?ns=d", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("code=%d", rec.Code)
	}
}

func rollback(c *fake.Clientset, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	RollbackDeployment(c)(rec, httptest.NewRequest("POST", "/api/rollback", bytes.NewBufferString(body)))
	return rec
}

func TestRollbackAppliesOldTemplateAfterDryRun(t *testing.T) {
	c := rolloutFixture()
	patches := 0
	c.PrependReactor("patch", "deployments", func(a k8stesting.Action) (bool, runtime.Object, error) {
		patches++
		_ = a
		return false, nil, nil
	})
	rec := rollback(c, `{"ns":"d","name":"web","revision":1}`)
	if rec.Code != 200 {
		t.Fatalf("code=%d %s", rec.Code, rec.Body.String())
	}
	if patches != 2 { // dry-run, then real apply
		t.Fatalf("patch calls=%d, want 2", patches)
	}
	dep, _ := c.AppsV1().Deployments("d").Get(context.Background(), "web", metav1.GetOptions{})
	if img := dep.Spec.Template.Spec.Containers[0].Image; img != "web:v1" {
		t.Errorf("image=%s want web:v1", img)
	}
	if _, ok := dep.Spec.Template.Labels["pod-template-hash"]; ok {
		t.Errorf("pod-template-hash label must be stripped: %v", dep.Spec.Template.Labels)
	}
}

func TestRollbackDryRunFailureDoesNotApply(t *testing.T) {
	c := rolloutFixture()
	n := 0
	c.PrependReactor("patch", "deployments", func(a k8stesting.Action) (bool, runtime.Object, error) {
		n++
		return true, nil, context.DeadlineExceeded
	})
	if rec := rollback(c, `{"ns":"d","name":"web","revision":1}`); rec.Code != 400 || n != 1 {
		t.Fatalf("code=%d patches=%d, want 400 and 1 (dry-run only)", rec.Code, n)
	}
}

func TestRollbackValidation(t *testing.T) {
	c := rolloutFixture()
	for body, want := range map[string]int{
		`{"ns":"d","name":"web","revision":2}`:  400, // already current
		`{"ns":"d","name":"web","revision":7}`:  404, // unknown revision
		`{"ns":"d","name":"web","revision":9}`:  404, // RS not owned by the deployment
		`{"ns":"d","name":"web"}`:               400,
		`{"ns":"d","name":"nope","revision":1}`: 404,
		`not json`:                              400,
	} {
		if rec := rollback(c, body); rec.Code != want {
			t.Errorf("%s: code=%d want %d (%s)", body, rec.Code, want, rec.Body.String())
		}
	}
}
