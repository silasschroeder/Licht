package handlers

import (
	"context"
	"fmt"
	"strings"

	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// Read-only RBAC browsing: ServiceAccounts, (Cluster)Roles, (Cluster)RoleBindings.

type ServiceAccountInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Secrets   int    `json:"secrets"`
	Age       string `json:"age"`
}

type RoleInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"` // empty for ClusterRole
	Rules     int    `json:"rules"`
	Age       string `json:"age"`
}

type RoleBindingInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"` // empty for ClusterRoleBinding
	Role      string `json:"role"`                // Kind/name
	Subjects  string `json:"subjects"`
	Age       string `json:"age"`
}

func FetchServiceAccounts(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.CoreV1().ServiceAccounts("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []ServiceAccountInfo{}
	for _, s := range list.Items {
		out = append(out, ServiceAccountInfo{s.Name, s.Namespace, len(s.Secrets), calculateAge(s.CreationTimestamp.Time)})
	}
	return out, nil
}

func FetchRoles(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.RbacV1().Roles("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []RoleInfo{}
	for _, r := range list.Items {
		out = append(out, RoleInfo{r.Name, r.Namespace, len(r.Rules), calculateAge(r.CreationTimestamp.Time)})
	}
	return out, nil
}

func FetchClusterRoles(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.RbacV1().ClusterRoles().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []RoleInfo{}
	for _, r := range list.Items {
		out = append(out, RoleInfo{Name: r.Name, Rules: len(r.Rules), Age: calculateAge(r.CreationTimestamp.Time)})
	}
	return out, nil
}

func FetchRoleBindings(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.RbacV1().RoleBindings("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []RoleBindingInfo{}
	for _, b := range list.Items {
		out = append(out, RoleBindingInfo{b.Name, b.Namespace, roleRef(b.RoleRef), subjectList(b.Subjects), calculateAge(b.CreationTimestamp.Time)})
	}
	return out, nil
}

func FetchClusterRoleBindings(ctx context.Context, client kubernetes.Interface) (interface{}, error) {
	list, err := client.RbacV1().ClusterRoleBindings().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []RoleBindingInfo{}
	for _, b := range list.Items {
		out = append(out, RoleBindingInfo{Name: b.Name, Role: roleRef(b.RoleRef), Subjects: subjectList(b.Subjects), Age: calculateAge(b.CreationTimestamp.Time)})
	}
	return out, nil
}

func roleRef(r rbacv1.RoleRef) string { return r.Kind + "/" + r.Name }

// subjectList renders subjects as "Kind:[ns/]name, ..." (e.g. "ServiceAccount:kube-system/coredns").
func subjectList(subs []rbacv1.Subject) string {
	parts := make([]string, 0, len(subs))
	for _, s := range subs {
		n := s.Name
		if s.Namespace != "" {
			n = fmt.Sprintf("%s/%s", s.Namespace, s.Name)
		}
		parts = append(parts, s.Kind+":"+n)
	}
	return strings.Join(parts, ", ")
}
