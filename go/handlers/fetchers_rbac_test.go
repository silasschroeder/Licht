package handlers

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestFetchRBAC(t *testing.T) {
	ctx := context.Background()
	c := fake.NewSimpleClientset(
		&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "sa", Namespace: "a"}, Secrets: []corev1.ObjectReference{{Name: "x"}}},
		&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "r", Namespace: "a"}, Rules: []rbacv1.PolicyRule{{}, {}}},
		&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "cr"}, Rules: []rbacv1.PolicyRule{{}}},
		&rbacv1.RoleBinding{
			ObjectMeta: metav1.ObjectMeta{Name: "rb", Namespace: "a"},
			RoleRef:    rbacv1.RoleRef{Kind: "Role", Name: "r"},
			Subjects:   []rbacv1.Subject{{Kind: "ServiceAccount", Name: "sa", Namespace: "a"}, {Kind: "User", Name: "bob"}},
		},
		&rbacv1.ClusterRoleBinding{
			ObjectMeta: metav1.ObjectMeta{Name: "crb"},
			RoleRef:    rbacv1.RoleRef{Kind: "ClusterRole", Name: "cr"},
		},
	)
	sa, _ := FetchServiceAccounts(ctx, c)
	if got := sa.([]ServiceAccountInfo); len(got) != 1 || got[0].Secrets != 1 || got[0].Namespace != "a" {
		t.Errorf("sa: %+v", got)
	}
	r, _ := FetchRoles(ctx, c)
	if got := r.([]RoleInfo); len(got) != 1 || got[0].Rules != 2 || got[0].Namespace != "a" {
		t.Errorf("role: %+v", got)
	}
	cr, _ := FetchClusterRoles(ctx, c)
	if got := cr.([]RoleInfo); len(got) != 1 || got[0].Rules != 1 || got[0].Namespace != "" {
		t.Errorf("clusterrole: %+v", got)
	}
	rb, _ := FetchRoleBindings(ctx, c)
	if got := rb.([]RoleBindingInfo); len(got) != 1 || got[0].Role != "Role/r" || got[0].Subjects != "ServiceAccount:a/sa, User:bob" {
		t.Errorf("rolebinding: %+v", got)
	}
	crb, _ := FetchClusterRoleBindings(ctx, c)
	if got := crb.([]RoleBindingInfo); len(got) != 1 || got[0].Role != "ClusterRole/cr" || got[0].Namespace != "" {
		t.Errorf("crb: %+v", got)
	}
}

func TestGetObjectYAMLMapRBAC(t *testing.T) {
	c := fake.NewSimpleClientset(&rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "crb"}})
	m, err := getObjectYAMLMap(context.Background(), c, "clusterrolebinding", "", "crb")
	if err != nil || m["kind"] != "ClusterRoleBinding" || m["apiVersion"] != "rbac.authorization.k8s.io/v1" {
		t.Fatalf("m=%v err=%v", m, err)
	}
}
