package handlers

import (
	"context"
	"fmt"

	"k8s.io/client-go/kubernetes"
)

// Info structs for the additional explorer kinds. Secret/ConfigMap expose only
// metadata and key names — never values.

type PVCInfo struct {
	Name         string `json:"name"`
	Namespace    string `json:"namespace"`
	Status       string `json:"status"`
	Volume       string `json:"volume"`
	Capacity     string `json:"capacity"`
	StorageClass string `json:"storageClass"`
	Age          string `json:"age"`
}

type PVInfo struct {
	Name         string `json:"name"`
	Capacity     string `json:"capacity"`
	AccessModes  string `json:"accessModes"`
	Status       string `json:"status"`
	Claim        string `json:"claim"`
	StorageClass string `json:"storageClass"`
	Age          string `json:"age"`
}

type StorageClassInfo struct {
	Name              string `json:"name"`
	Provisioner       string `json:"provisioner"`
	ReclaimPolicy     string `json:"reclaimPolicy"`
	VolumeBindingMode string `json:"volumeBindingMode"`
	AllowExpansion    bool   `json:"allowExpansion"`
	IsDefault         bool   `json:"isDefault"`
	Age               string `json:"age"`
}

type IngressInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Class     string `json:"class"`
	Hosts     string `json:"hosts"`
	Age       string `json:"age"`
}

type HPAInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Reference string `json:"reference"`
	MinPods   int32  `json:"minPods"`
	MaxPods   int32  `json:"maxPods"`
	Replicas  int32  `json:"replicas"`
	Age       string `json:"age"`
}

type ConfigMapInfo struct {
	Name      string   `json:"name"`
	Namespace string   `json:"namespace"`
	Keys      []string `json:"keys"`
	Age       string   `json:"age"`
}

type SecretInfo struct {
	Name      string   `json:"name"`
	Namespace string   `json:"namespace"`
	Type      string   `json:"type"`
	Keys      []string `json:"keys"` // key names only, never values
	Age       string   `json:"age"`
}

func FetchPVCs(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.CoreV1().PersistentVolumeClaims("").List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []PVCInfo{}
	for _, c := range list.Items {
		cap := ""
		if q, ok := c.Status.Capacity["storage"]; ok {
			cap = q.String()
		}
		sc := ""
		if c.Spec.StorageClassName != nil {
			sc = *c.Spec.StorageClassName
		}
		out = append(out, PVCInfo{
			Name:         c.Name,
			Namespace:    c.Namespace,
			Status:       string(c.Status.Phase),
			Volume:       c.Spec.VolumeName,
			Capacity:     cap,
			StorageClass: sc,
			Age:          calculateAge(c.CreationTimestamp.Time),
		})
	}
	return out, nil
}

func FetchPVs(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.CoreV1().PersistentVolumes().List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []PVInfo{}
	for _, v := range list.Items {
		cap := ""
		if q, ok := v.Spec.Capacity["storage"]; ok {
			cap = q.String()
		}
		modes := ""
		for i, m := range v.Spec.AccessModes {
			if i > 0 {
				modes += ","
			}
			modes += string(m)
		}
		claim := ""
		if v.Spec.ClaimRef != nil {
			claim = v.Spec.ClaimRef.Namespace + "/" + v.Spec.ClaimRef.Name
		}
		out = append(out, PVInfo{
			Name:         v.Name,
			Capacity:     cap,
			AccessModes:  modes,
			Status:       string(v.Status.Phase),
			Claim:        claim,
			StorageClass: v.Spec.StorageClassName,
			Age:          calculateAge(v.CreationTimestamp.Time),
		})
	}
	return out, nil
}

func FetchIngresses(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.NetworkingV1().Ingresses("").List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []IngressInfo{}
	for _, in := range list.Items {
		hosts := ""
		for i, rule := range in.Spec.Rules {
			if i > 0 {
				hosts += ", "
			}
			hosts += rule.Host
		}
		class := ""
		if in.Spec.IngressClassName != nil {
			class = *in.Spec.IngressClassName
		}
		out = append(out, IngressInfo{
			Name:      in.Name,
			Namespace: in.Namespace,
			Class:     class,
			Hosts:     hosts,
			Age:       calculateAge(in.CreationTimestamp.Time),
		})
	}
	return out, nil
}

func FetchHPAs(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.AutoscalingV2().HorizontalPodAutoscalers("").List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []HPAInfo{}
	for _, h := range list.Items {
		min := int32(1)
		if h.Spec.MinReplicas != nil {
			min = *h.Spec.MinReplicas
		}
		out = append(out, HPAInfo{
			Name:      h.Name,
			Namespace: h.Namespace,
			Reference: fmt.Sprintf("%s/%s", h.Spec.ScaleTargetRef.Kind, h.Spec.ScaleTargetRef.Name),
			MinPods:   min,
			MaxPods:   h.Spec.MaxReplicas,
			Replicas:  h.Status.CurrentReplicas,
			Age:       calculateAge(h.CreationTimestamp.Time),
		})
	}
	return out, nil
}

func FetchConfigMaps(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.CoreV1().ConfigMaps("").List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []ConfigMapInfo{}
	for _, c := range list.Items {
		keys := make([]string, 0, len(c.Data))
		for k := range c.Data {
			keys = append(keys, k)
		}
		out = append(out, ConfigMapInfo{
			Name:      c.Name,
			Namespace: c.Namespace,
			Keys:      keys,
			Age:       calculateAge(c.CreationTimestamp.Time),
		})
	}
	return out, nil
}

func FetchSecrets(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.CoreV1().Secrets("").List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []SecretInfo{}
	for _, s := range list.Items {
		keys := make([]string, 0, len(s.Data))
		for k := range s.Data {
			keys = append(keys, k) // names only; values never leave the API
		}
		out = append(out, SecretInfo{
			Name:      s.Name,
			Namespace: s.Namespace,
			Type:      string(s.Type),
			Keys:      keys,
			Age:       calculateAge(s.CreationTimestamp.Time),
		})
	}
	return out, nil
}

// FetchStorageClasses lists StorageClasses (read-only).
func FetchStorageClasses(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.StorageV1().StorageClasses().List(ctx, listOpts(ctx))
	if err != nil {
		return nil, err
	}
	out := []StorageClassInfo{}
	for _, sc := range list.Items {
		reclaim, binding := "Delete", "Immediate"
		if sc.ReclaimPolicy != nil {
			reclaim = string(*sc.ReclaimPolicy)
		}
		if sc.VolumeBindingMode != nil {
			binding = string(*sc.VolumeBindingMode)
		}
		def := sc.Annotations["storageclass.kubernetes.io/is-default-class"] == "true" ||
			sc.Annotations["storageclass.beta.kubernetes.io/is-default-class"] == "true"
		out = append(out, StorageClassInfo{
			Name: sc.Name, Provisioner: sc.Provisioner, ReclaimPolicy: reclaim, VolumeBindingMode: binding,
			AllowExpansion: sc.AllowVolumeExpansion != nil && *sc.AllowVolumeExpansion,
			IsDefault:      def, Age: calculateAge(sc.CreationTimestamp.Time),
		})
	}
	return out, nil
}
