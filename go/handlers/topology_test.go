package handlers

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestFetchTopology(t *testing.T) {
	yes := true
	two := int32(2)
	client := fake.NewSimpleClientset(
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "n1", Labels: map[string]string{"topology.kubernetes.io/zone": "z1"}},
			Status: corev1.NodeStatus{Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}}}},
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "shop"}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop"},
			Spec:   appsv1.DeploymentSpec{Replicas: &two, Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}},
			Status: appsv1.DeploymentStatus{ReadyReplicas: 1}},
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "web-abc", Namespace: "shop",
			OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web", Controller: &yes}}}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-abc-1", Namespace: "shop",
			OwnerReferences: []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "web-abc", Controller: &yes}}},
			Spec: corev1.PodSpec{NodeName: "n1", Containers: []corev1.Container{{Name: "c"}},
				Volumes: []corev1.Volume{{Name: "d", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data"}}}}},
			Status: corev1.PodStatus{Phase: corev1.PodPending, ContainerStatuses: []corev1.ContainerStatus{{Name: "c", RestartCount: 4,
				State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff"}}}}}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "bare", Namespace: "shop", Labels: map[string]string{"x": "y"}},
			Status: corev1.PodStatus{Phase: corev1.PodPending, Conditions: []corev1.PodCondition{{Type: corev1.PodScheduled, Status: corev1.ConditionFalse, Reason: "Unschedulable"}}}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop"}, Spec: corev1.ServiceSpec{Selector: map[string]string{"app": "web"}}},
		&corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "data", Namespace: "shop"}, Spec: corev1.PersistentVolumeClaimSpec{VolumeName: "pv1"}, Status: corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimBound}},
		&corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv1"}, Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: "shop", Name: "data"}}},
	)
	v, err := FetchTopology(context.Background(), client)
	if err != nil {
		t.Fatal(err)
	}
	topo := v.(Topology)
	if len(topo.Nodes) != 1 || !topo.Nodes[0].Ready || topo.Nodes[0].Zone != "z1" {
		t.Errorf("nodes: %+v", topo.Nodes)
	}
	if len(topo.Workloads) != 1 || topo.Workloads[0].Desired != 2 || topo.Workloads[0].Ready != 1 || topo.Workloads[0].Selector["app"] != "web" {
		t.Errorf("workloads: %+v", topo.Workloads)
	}
	byName := map[string]TopoPod{}
	for _, p := range topo.Pods {
		byName[p.Name] = p
	}
	p := byName["web-abc-1"]
	if p.OwnerKind != "Deployment" || p.OwnerName != "web" || p.Reason != "ImagePullBackOff" || p.Restarts != 4 || p.Ready != "0/1" || len(p.PVCs) != 1 || p.Labels != nil {
		t.Errorf("owned pod: %+v", p)
	}
	b := byName["bare"]
	if b.OwnerKind != "" || b.Reason != "Unschedulable" || b.Labels["x"] != "y" {
		t.Errorf("bare pod: %+v", b)
	}
	if len(topo.Services) != 1 || topo.Services[0].Selector["app"] != "web" {
		t.Errorf("services: %+v", topo.Services)
	}
	if len(topo.PVCs) != 1 || topo.PVCs[0].Volume != "pv1" || len(topo.PVs) != 1 || topo.PVs[0].Claim != "shop/data" {
		t.Errorf("volumes: %+v %+v", topo.PVCs, topo.PVs)
	}

	w := httptest.NewRecorder()
	MakeResourceHandler(client, FetchTopology)(w, httptest.NewRequest("GET", "/api/topology", nil))
	var decoded map[string]json.RawMessage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &decoded) != nil || decoded["pods"] == nil {
		t.Fatalf("handler: %d %s", w.Code, w.Body.String())
	}
}

func TestPodReasonSidecarAndInit(t *testing.T) {
	done := corev1.ContainerStatus{State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Completed"}}}
	crash := corev1.ContainerStatus{State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}}
	p := &corev1.Pod{Status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{done, crash}}}
	if got := podReason(p); got != "CrashLoopBackOff" {
		t.Fatalf("finished sidecar masked crash: %q", got)
	}
	initFail := corev1.ContainerStatus{State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{ExitCode: 1}}}
	p = &corev1.Pod{Status: corev1.PodStatus{Phase: corev1.PodPending, InitContainerStatuses: []corev1.ContainerStatus{initFail}}}
	if got := podReason(p); got != "Error" {
		t.Fatalf("init container not inspected: %q", got)
	}
}
