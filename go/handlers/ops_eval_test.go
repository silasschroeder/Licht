package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/intstr"
)

// Kubelets >= 1.3x may report a crash loop's back-off as Terminated/Error.
func TestDetectTerminatedRestartingIsCrashLoop(t *testing.T) {
	st := corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{
		Name: "app", RestartCount: 3,
		State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Error", ExitCode: 1}},
	}}}
	if kind, _, c, _ := detectPod(rsOwned("p", "rs", st)); kind != "CrashLoopBackOff" || c != "app" {
		t.Fatalf("got %q/%q", kind, c)
	}
	st.ContainerStatuses[0].RestartCount = 0 // first exit, not a loop yet
	if kind, _, _, _ := detectPod(rsOwned("p", "rs", st)); kind != "" {
		t.Fatalf("first termination flagged as %q", kind)
	}
}

func probeDeploy() map[string]interface{} {
	d := deploy("web", "nginx:1")
	c := &d.Spec.Template.Spec.Containers[0]
	c.Ports = []corev1.ContainerPort{{ContainerPort: 80}}
	c.LivenessProbe = &corev1.Probe{ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{Path: "/", Port: intstr.FromInt(8080)}}}
	c.ReadinessProbe = &corev1.Probe{ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{Path: "/", Port: intstr.FromInt(8080)}}}
	c.Resources.Limits = corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Mi")}
	c.Env = append(c.Env, corev1.EnvVar{Name: "LOG_LEVEL", ValueFrom: &corev1.EnvVarSource{ConfigMapKeyRef: &corev1.ConfigMapKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "app-settings"}, Key: "log-level"}}})
	d.Spec.Template.Spec.NodeSelector = map[string]string{"disk": "nvme"}
	return toMap(d)
}

func TestRulesFixProbePort(t *testing.T) {
	o, _ := newTestOps(t, "")
	obj := probeDeploy()
	for _, kind := range []string{"ProbeFailing", "CrashLoopBackOff"} {
		inc := &Incident{Kind: kind, Namespace: "faults-x", Object: ObjectRef{"Deployment", "faults-x", "web"}, Container: "app"}
		p := o.rulesDiagnose(context.Background(), inc, obj)
		if !strings.Contains(string(p.Patch), `"livenessProbe":{"httpGet":{"port":80}}`) || !strings.Contains(string(p.Patch), `"readinessProbe":{"httpGet":{"port":80}}`) {
			t.Errorf("%s: patch %s", kind, p.Patch)
		}
		if err := validateProposal(p, inc, obj, OpsSettings{EnabledActions: []string{"patch"}}); err != nil {
			t.Errorf("%s: %v", kind, err)
		}
	}
}

// The mock reads the real prompt and must answer every eval scenario class
// with a proposal the validator accepts.
func TestMockCoversScenarioClasses(t *testing.T) {
	o, _ := newTestOps(t, "mock")
	obj := probeDeploy()
	ref := ObjectRef{"Deployment", "faults-x", "web"}
	all := OpsSettings{EnabledActions: []string{"patch", "create"}}
	cases := []struct {
		inc  Incident
		want string
	}{
		{Incident{Kind: "OOMKilled"}, `"memory":"32Mi"`},
		{Incident{Kind: "ProbeFailing"}, `"httpGet":{"port":80}`},
		{Incident{Kind: "CreateContainerConfigError", MissingConfigMaps: []string{"app-settings"}, Evidence: []string{`configmap "app-settings" not found`}}, `"log-level":""`},
		{Incident{Kind: "Unschedulable", Evidence: []string{"0/2 nodes are available: 1 node(s) didn't match Pod's node affinity/selector."}}, `"nodeSelector":null`},
	}
	for _, tc := range cases {
		inc := tc.inc
		inc.Namespace, inc.Object, inc.Container, inc.Reason = "faults-x", ref, "app", inc.Kind
		reply := mockLLM([]chatMessage{{Role: "user", Content: o.buildPrompt(context.Background(), &inc, obj)}})
		lp, err := parseLLMProposal(reply)
		if err != nil {
			t.Fatalf("%s: %v (%s)", inc.Kind, err, reply)
		}
		body, _ := json.Marshal(lp)
		if !strings.Contains(string(body), tc.want) {
			t.Errorf("%s: want %s in %s", inc.Kind, tc.want, body)
		}
		p := &Proposal{Action: lp.Action, Target: lp.Target, Patch: lp.Patch, Manifest: lp.Manifest}
		live := obj
		if p.Action == "create" {
			live = nil
		}
		if err := validateProposal(p, &inc, live, all); err != nil {
			t.Errorf("%s: mock proposal rejected: %v", inc.Kind, err)
		}
	}
}
