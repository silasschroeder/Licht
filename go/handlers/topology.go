package handlers

import (
	"context"
	"fmt"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// Topology is a compact, whole-cluster structural snapshot for the /lab views:
// one List per kind, ownership resolved server-side (Pod -> ReplicaSet -> Deployment, Job -> CronJob).
type Topology struct {
	Nodes      []TopoNode     `json:"nodes"`
	Namespaces []string       `json:"namespaces"`
	Workloads  []TopoWorkload `json:"workloads"`
	Pods       []TopoPod      `json:"pods"`
	Services   []TopoService  `json:"services"`
	PVCs       []TopoPVC      `json:"pvcs"`
	PVs        []TopoPV       `json:"pvs"`
}

type TopoNode struct {
	Name     string `json:"name"`
	Ready    bool   `json:"ready"`
	CPUMilli int64  `json:"cpuMilli"`
	MemBytes int64  `json:"memBytes"`
	Zone     string `json:"zone,omitempty"`
}

type TopoWorkload struct {
	Kind     string            `json:"kind"`
	NS       string            `json:"ns"`
	Name     string            `json:"name"`
	Desired  int32             `json:"desired"`
	Ready    int32             `json:"ready"`
	Selector map[string]string `json:"selector,omitempty"`
	// Labels are the pod template labels, so a Service selector can be matched per workload without shipping 10k pod label sets.
	Labels map[string]string `json:"labels,omitempty"`
}

type TopoPod struct {
	NS        string   `json:"ns"`
	Name      string   `json:"name"`
	Node      string   `json:"node,omitempty"`
	Phase     string   `json:"phase"`
	Reason    string   `json:"reason,omitempty"`
	Ready     string   `json:"ready"`
	Restarts  int32    `json:"restarts"`
	OwnerKind string   `json:"ownerKind,omitempty"`
	OwnerName string   `json:"ownerName,omitempty"`
	PVCs      []string `json:"pvcs,omitempty"`
	// Labels only for pods without a workload owner (otherwise use the workload's template labels).
	Labels map[string]string `json:"labels,omitempty"`
}

type TopoService struct {
	NS       string            `json:"ns"`
	Name     string            `json:"name"`
	Selector map[string]string `json:"selector,omitempty"`
}

type TopoPVC struct {
	NS     string `json:"ns"`
	Name   string `json:"name"`
	Volume string `json:"volume,omitempty"`
	Phase  string `json:"phase"`
}

type TopoPV struct {
	Name  string `json:"name"`
	Phase string `json:"phase"`
	Claim string `json:"claim,omitempty"` // "ns/name"
}

func controllerOf(m metav1.ObjectMeta) *metav1.OwnerReference {
	for i := range m.OwnerReferences {
		if r := &m.OwnerReferences[i]; r.Controller != nil && *r.Controller {
			return r
		}
	}
	return nil
}

// podReason mirrors kubectl's STATUS column: the most specific reason wins over the phase.
// A failing init container wins, then any waiting container, then a terminated container that did not just
// complete (so a finished sidecar does not mask a crashing app container). Kept in sync with
// frontend/hooks/useKubernetesData.ts podReason.
func podReason(p *v1.Pod) string {
	for _, cs := range p.Status.InitContainerStatuses {
		if t := cs.State.Terminated; t != nil && t.ExitCode != 0 {
			if t.Reason != "" {
				return t.Reason
			}
			return "Error"
		}
		if w := cs.State.Waiting; w != nil && w.Reason != "" && w.Reason != "PodInitializing" {
			return w.Reason
		}
	}
	for _, cs := range p.Status.ContainerStatuses {
		if w := cs.State.Waiting; w != nil && w.Reason != "" {
			return w.Reason
		}
	}
	if p.Status.Phase != v1.PodSucceeded {
		for _, cs := range p.Status.ContainerStatuses {
			if t := cs.State.Terminated; t != nil && t.Reason != "" && t.Reason != "Completed" {
				return t.Reason
			}
		}
	}
	if p.Status.Reason != "" {
		return p.Status.Reason
	}
	for _, c := range p.Status.Conditions {
		if c.Type == v1.PodScheduled && c.Status == v1.ConditionFalse && c.Reason != "" {
			return c.Reason
		}
	}
	return ""
}

func selectorMap(s *metav1.LabelSelector) map[string]string {
	if s == nil {
		return nil
	}
	return s.MatchLabels
}

// FetchTopology lists every kind once and joins them in memory.
func FetchTopology(ctx context.Context, c kubernetes.Interface) (interface{}, error) {
	all := metav1.ListOptions{}
	wrap := func(kind string, err error) error { return fmt.Errorf("list %s: %w", kind, err) }
	t := Topology{Nodes: []TopoNode{}, Namespaces: []string{}, Workloads: []TopoWorkload{}, Pods: []TopoPod{}, Services: []TopoService{}, PVCs: []TopoPVC{}, PVs: []TopoPV{}}

	nodes, err := c.CoreV1().Nodes().List(ctx, all)
	if err != nil {
		return nil, wrap("nodes", err)
	}
	for _, n := range nodes.Items {
		ready := false
		for _, cond := range n.Status.Conditions {
			if cond.Type == v1.NodeReady {
				ready = cond.Status == v1.ConditionTrue
			}
		}
		zone := n.Labels["topology.kubernetes.io/zone"]
		t.Nodes = append(t.Nodes, TopoNode{Name: n.Name, Ready: ready, CPUMilli: n.Status.Allocatable.Cpu().MilliValue(), MemBytes: n.Status.Allocatable.Memory().Value(), Zone: zone})
	}

	nss, err := c.CoreV1().Namespaces().List(ctx, all)
	if err != nil {
		return nil, wrap("namespaces", err)
	}
	for _, n := range nss.Items {
		t.Namespaces = append(t.Namespaces, n.Name)
	}

	apps := c.AppsV1()
	deps, err := apps.Deployments("").List(ctx, all)
	if err != nil {
		return nil, wrap("deployments", err)
	}
	for _, d := range deps.Items {
		want := int32(1)
		if d.Spec.Replicas != nil {
			want = *d.Spec.Replicas
		}
		t.Workloads = append(t.Workloads, TopoWorkload{"Deployment", d.Namespace, d.Name, want, d.Status.ReadyReplicas, selectorMap(d.Spec.Selector), d.Spec.Template.Labels})
	}
	sts, err := apps.StatefulSets("").List(ctx, all)
	if err != nil {
		return nil, wrap("statefulsets", err)
	}
	for _, s := range sts.Items {
		want := int32(1)
		if s.Spec.Replicas != nil {
			want = *s.Spec.Replicas
		}
		t.Workloads = append(t.Workloads, TopoWorkload{"StatefulSet", s.Namespace, s.Name, want, s.Status.ReadyReplicas, selectorMap(s.Spec.Selector), s.Spec.Template.Labels})
	}
	dss, err := apps.DaemonSets("").List(ctx, all)
	if err != nil {
		return nil, wrap("daemonsets", err)
	}
	for _, d := range dss.Items {
		t.Workloads = append(t.Workloads, TopoWorkload{"DaemonSet", d.Namespace, d.Name, d.Status.DesiredNumberScheduled, d.Status.NumberReady, selectorMap(d.Spec.Selector), d.Spec.Template.Labels})
	}
	cjs, err := c.BatchV1().CronJobs("").List(ctx, all)
	if err != nil {
		return nil, wrap("cronjobs", err)
	}
	for _, j := range cjs.Items {
		t.Workloads = append(t.Workloads, TopoWorkload{"CronJob", j.Namespace, j.Name, int32(len(j.Status.Active)), int32(len(j.Status.Active)), nil, j.Spec.JobTemplate.Spec.Template.Labels})
	}

	// owner maps: ns/name of an intermediate controller -> its top-level owner
	type ref struct{ kind, name string }
	parent := map[string]ref{}
	rss, err := apps.ReplicaSets("").List(ctx, all)
	if err != nil {
		return nil, wrap("replicasets", err)
	}
	for _, rs := range rss.Items {
		if o := controllerOf(rs.ObjectMeta); o != nil {
			parent["ReplicaSet/"+rs.Namespace+"/"+rs.Name] = ref{o.Kind, o.Name}
		}
	}
	jobs, err := c.BatchV1().Jobs("").List(ctx, all)
	if err != nil {
		return nil, wrap("jobs", err)
	}
	for _, j := range jobs.Items {
		if o := controllerOf(j.ObjectMeta); o != nil {
			parent["Job/"+j.Namespace+"/"+j.Name] = ref{o.Kind, o.Name}
			continue
		}
		want := int32(1)
		if j.Spec.Completions != nil {
			want = *j.Spec.Completions
		}
		t.Workloads = append(t.Workloads, TopoWorkload{"Job", j.Namespace, j.Name, want, j.Status.Succeeded, selectorMap(j.Spec.Selector), j.Spec.Template.Labels})
	}

	pods, err := c.CoreV1().Pods("").List(ctx, all)
	if err != nil {
		return nil, wrap("pods", err)
	}
	t.Pods = make([]TopoPod, 0, len(pods.Items))
	for i := range pods.Items {
		p := &pods.Items[i]
		var restarts int32
		for _, cs := range p.Status.ContainerStatuses {
			restarts += cs.RestartCount
		}
		tp := TopoPod{NS: p.Namespace, Name: p.Name, Node: p.Spec.NodeName, Phase: string(p.Status.Phase), Reason: podReason(p),
			Ready: fmt.Sprintf("%d/%d", countReadyContainers(p.Status.ContainerStatuses), len(p.Spec.Containers)), Restarts: restarts}
		if o := controllerOf(p.ObjectMeta); o != nil {
			tp.OwnerKind, tp.OwnerName = o.Kind, o.Name
			if up, ok := parent[o.Kind+"/"+p.Namespace+"/"+o.Name]; ok {
				tp.OwnerKind, tp.OwnerName = up.kind, up.name
			}
		} else {
			tp.Labels = p.Labels
		}
		for _, v := range p.Spec.Volumes {
			if v.PersistentVolumeClaim != nil {
				tp.PVCs = append(tp.PVCs, v.PersistentVolumeClaim.ClaimName)
			}
		}
		t.Pods = append(t.Pods, tp)
	}

	svcs, err := c.CoreV1().Services("").List(ctx, all)
	if err != nil {
		return nil, wrap("services", err)
	}
	for _, s := range svcs.Items {
		t.Services = append(t.Services, TopoService{s.Namespace, s.Name, s.Spec.Selector})
	}
	pvcs, err := c.CoreV1().PersistentVolumeClaims("").List(ctx, all)
	if err != nil {
		return nil, wrap("pvcs", err)
	}
	for _, p := range pvcs.Items {
		t.PVCs = append(t.PVCs, TopoPVC{p.Namespace, p.Name, p.Spec.VolumeName, string(p.Status.Phase)})
	}
	pvs, err := c.CoreV1().PersistentVolumes().List(ctx, all)
	if err != nil {
		return nil, wrap("pvs", err)
	}
	for _, p := range pvs.Items {
		claim := ""
		if r := p.Spec.ClaimRef; r != nil {
			claim = r.Namespace + "/" + r.Name
		}
		t.PVs = append(t.PVs, TopoPV{p.Name, string(p.Status.Phase), claim})
	}
	return t, nil
}
