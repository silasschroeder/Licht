package handlers

import (
	"context"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestAppOfFallbackOrder(t *testing.T) {
	rel := map[string]string{annoHelmRel: "rel"}
	cases := []struct {
		name   string
		labels map[string]string
		annos  map[string]string
		want   string
	}{
		{"part-of wins", map[string]string{labelPartOf: "shop", labelInstance: "inst"}, rel, "shop"},
		{"instance next", map[string]string{labelInstance: "inst"}, rel, "inst"},
		{"helm release last", map[string]string{"app": "x"}, rel, "rel"},
		{"none", map[string]string{"app": "x"}, nil, ""},
		{"nil maps", nil, nil, ""},
	}
	for _, c := range cases {
		if got := appOf(c.labels, c.annos); got != c.want {
			t.Errorf("%s: appOf = %q, want %q", c.name, got, c.want)
		}
	}
}

// Every workload summary carries the app so the REST fetch and the watch stream agree.
func TestFetchWorkloadsCarryApp(t *testing.T) {
	meta := func(name string) metav1.ObjectMeta {
		return metav1.ObjectMeta{Name: name, Namespace: "ns", Labels: map[string]string{labelPartOf: "shop"}}
	}
	client := fake.NewSimpleClientset(
		&appsv1.Deployment{ObjectMeta: meta("d")},
		&appsv1.StatefulSet{ObjectMeta: meta("s")},
		&appsv1.DaemonSet{ObjectMeta: meta("ds")},
		&batchv1.Job{ObjectMeta: meta("j")},
		&batchv1.CronJob{ObjectMeta: meta("cj")},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "plain", Namespace: "ns"}},
	)
	ctx := context.Background()
	d, _ := FetchDeployments(ctx, client)
	apps := map[string]string{}
	for _, x := range d.([]DeployInfo) {
		apps[x.Name] = x.App
	}
	if apps["d"] != "shop" || apps["plain"] != "" {
		t.Errorf("deployments: %v", apps)
	}
	s, _ := FetchStatefulSets(ctx, client)
	ds, _ := FetchDaemonSets(ctx, client)
	j, _ := FetchJobs(ctx, client)
	cj, _ := FetchCronJobs(ctx, client)
	got := []string{s.([]SSInfo)[0].App, ds.([]DSInfo)[0].App, j.([]JobInfo)[0].App, cj.([]CronJobInfo)[0].App}
	for i, a := range got {
		if a != "shop" {
			t.Errorf("workload %d app = %q, want shop", i, a)
		}
	}
}
