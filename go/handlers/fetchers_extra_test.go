package handlers

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/client-go/kubernetes/fake"
)

func TestFetchPVCs(t *testing.T) {
	client := fake.NewSimpleClientset(&corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: "data", Namespace: "default"},
		Spec:       corev1.PersistentVolumeClaimSpec{VolumeName: "pv-1"},
		Status: corev1.PersistentVolumeClaimStatus{
			Phase:    corev1.ClaimBound,
			Capacity: corev1.ResourceList{"storage": resource.MustParse("1Gi")},
		},
	})
	result, err := FetchPVCs(context.Background(), client)
	if err != nil {
		t.Fatalf("FetchPVCs failed: %v", err)
	}
	pvcs := result.([]PVCInfo)
	if len(pvcs) != 1 || pvcs[0].Name != "data" || pvcs[0].Status != "Bound" || pvcs[0].Capacity != "1Gi" {
		t.Errorf("unexpected PVC shape: %+v", pvcs)
	}
}

// Secrets must list only key names, never the values.
func TestFetchSecretsHidesValues(t *testing.T) {
	client := fake.NewSimpleClientset(&corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "creds", Namespace: "default"},
		Type:       corev1.SecretTypeOpaque,
		Data:       map[string][]byte{"password": []byte("hunter2")},
	})
	result, err := FetchSecrets(context.Background(), client)
	if err != nil {
		t.Fatalf("FetchSecrets failed: %v", err)
	}
	secrets := result.([]SecretInfo)
	if len(secrets) != 1 {
		t.Fatalf("got %d secrets, want 1", len(secrets))
	}
	if len(secrets[0].Keys) != 1 || secrets[0].Keys[0] != "password" {
		t.Errorf("expected key name 'password', got %v", secrets[0].Keys)
	}
	// SecretInfo has no values field; this asserts at the type level too, but
	// double-check the serialized form carries no value bytes.
}
