package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynfake "k8s.io/client-go/dynamic/fake"
)

func testCRD(name, group, kind, plural, scope string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "apiextensions.k8s.io/v1",
		"kind":       "CustomResourceDefinition",
		"metadata":   map[string]interface{}{"name": name},
		"spec": map[string]interface{}{
			"group": group, "scope": scope,
			"names": map[string]interface{}{"kind": kind, "plural": plural, "shortNames": []interface{}{"wd"}},
			"versions": []interface{}{
				map[string]interface{}{"name": "v1alpha1", "served": true, "storage": false},
				map[string]interface{}{
					"name": "v1", "served": true, "storage": true,
					"additionalPrinterColumns": []interface{}{
						map[string]interface{}{"name": "Name", "type": "string", "jsonPath": ".metadata.name"},
						map[string]interface{}{"name": "Replicas", "type": "integer", "jsonPath": ".spec.replicas"},
						map[string]interface{}{"name": "Phase", "type": "string", "jsonPath": ".status.phase"},
						map[string]interface{}{"name": "Age", "type": "date", "jsonPath": ".metadata.creationTimestamp"},
					},
				},
			},
		},
	}}
}

func testWidget(ns, name string, replicas int64, phase string) *unstructured.Unstructured {
	o := map[string]interface{}{
		"apiVersion": "example.com/v1", "kind": "Widget",
		"metadata": map[string]interface{}{"name": name, "namespace": ns, "managedFields": []interface{}{map[string]interface{}{"manager": "x"}}},
		"spec":     map[string]interface{}{"replicas": replicas},
	}
	if phase != "" {
		o["status"] = map[string]interface{}{"phase": phase}
	}
	return &unstructured.Unstructured{Object: o}
}

func newDyn(objs ...runtime.Object) *dynfake.FakeDynamicClient {
	return dynfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{
			crdGVR: "CustomResourceDefinitionList",
			{Group: "example.com", Version: "v1", Resource: "widgets"}:        "WidgetList",
			{Group: "example.com", Version: "v1", Resource: "clusterwidgets"}: "ClusterWidgetList",
		}, objs...)
}

func TestFetchCRDs(t *testing.T) {
	dyn := newDyn(
		testCRD("widgets.example.com", "example.com", "Widget", "widgets", "Namespaced"),
		testCRD("clusterwidgets.example.com", "example.com", "ClusterWidget", "clusterwidgets", "Cluster"),
	)
	got, err := FetchCRDs(context.Background(), dyn)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("want 2 crds, got %+v", got)
	}
	// sorted by group then kind
	if got[0].Kind != "ClusterWidget" || got[1].Kind != "Widget" {
		t.Errorf("order: %+v", got)
	}
	w := got[1]
	if w.Version != "v1" || w.Scope != "Namespaced" || w.Plural != "widgets" || w.Name != "widgets.example.com" {
		t.Errorf("widget: %+v", w)
	}
	// Name/Age printer columns are dropped (rendered by the table itself).
	if len(w.Columns) != 2 || w.Columns[0].Name != "Replicas" || w.Columns[1].JSONPath != ".status.phase" {
		t.Errorf("columns: %+v", w.Columns)
	}
	if len(w.ShortNames) != 1 {
		t.Errorf("shortNames: %+v", w.ShortNames)
	}
}

func TestFetchCustomResources(t *testing.T) {
	dyn := newDyn(
		testCRD("widgets.example.com", "example.com", "Widget", "widgets", "Namespaced"),
		testWidget("a", "w1", 3, "Ready"),
		testWidget("b", "w2", 1, ""),
	)
	ctx := context.Background()
	all, err := FetchCustomResources(ctx, dyn, "example.com", "v1", "widgets", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Items) != 2 {
		t.Fatalf("want 2, got %+v", all.Items)
	}
	byName := map[string]CustomResourceRow{}
	for _, r := range all.Items {
		byName[r.Name] = r
	}
	if r := byName["w1"]; r.Cells["Replicas"] != "3" || r.Cells["Phase"] != "Ready" || r.Namespace != "a" {
		t.Errorf("w1: %+v", r)
	}
	if r := byName["w2"]; r.Cells["Phase"] != "" || r.Cells["Replicas"] != "1" {
		t.Errorf("w2 (missing status): %+v", r)
	}
	scoped, err := FetchCustomResources(ctx, dyn, "example.com", "v1", "widgets", "a")
	if err != nil || len(scoped.Items) != 1 || scoped.Items[0].Name != "w1" {
		t.Errorf("namespace scoping: %+v err=%v", scoped, err)
	}
}

func TestFetchCustomResourcesRequiresCRD(t *testing.T) {
	dyn := newDyn(testWidget("a", "w1", 1, ""))
	if _, err := FetchCustomResources(context.Background(), dyn, "example.com", "v1", "widgets", ""); err == nil {
		t.Fatal("expected error when no CRD exists (endpoint must not be a generic reader)")
	}
	if _, err := FetchCustomResources(context.Background(), dyn, "", "v1", "secrets", ""); err == nil {
		t.Fatal("core group must be rejected")
	}
}

func TestCustomResourceHandlers(t *testing.T) {
	dyn := newDyn(
		testCRD("widgets.example.com", "example.com", "Widget", "widgets", "Namespaced"),
		testWidget("a", "w1", 3, "Ready"),
	)
	r := mux.NewRouter()
	r.Handle("/api/crds", ListCRDs(dyn))
	r.Handle("/api/custom/{group}/{version}/{plural}", ListCustomResources(dyn))
	r.Handle("/api/custom/{group}/{version}/{plural}/{name}/yaml", GetCustomResourceYAML(dyn))

	do := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	if rec := do("/api/crds"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"plural":"widgets"`) {
		t.Errorf("crds: %d %s", rec.Code, rec.Body.String())
	}
	if rec := do("/api/custom/example.com/v1/widgets?namespace=a"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"Phase":"Ready"`) {
		t.Errorf("list: %d %s", rec.Code, rec.Body.String())
	}
	if rec := do("/api/custom/example.com/v1/nope"); rec.Code != 404 {
		t.Errorf("unknown crd should 404, got %d", rec.Code)
	}
	if rec := do("/api/custom/example.com/v1/widgets/w1/yaml"); rec.Code != 400 {
		t.Errorf("namespaced yaml without namespace should 400, got %d", rec.Code)
	}
	rec := do("/api/custom/example.com/v1/widgets/w1/yaml?namespace=a")
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, "kind: Widget") || !strings.Contains(body, "phase: Ready") || strings.Contains(body, "managedFields") {
		t.Errorf("yaml: %d %s", rec.Code, body)
	}
}
