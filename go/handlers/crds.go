package handlers

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/gorilla/mux"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/util/jsonpath"
	"sigs.k8s.io/yaml"
)

// CRDs are read through the dynamic client (apiextensions.k8s.io/v1) so no
// extra Go module is needed.
var crdGVR = schema.GroupVersionResource{
	Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions",
}

// CRDColumn is one additionalPrinterColumn of a CRD.
type CRDColumn struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	JSONPath string `json:"jsonPath"`
}

// CRDInfo summarises a CustomResourceDefinition for the rail. Only the
// served version that is also the storage version (else the first served) is
// reported.
type CRDInfo struct {
	Name       string      `json:"name"` // plural.group
	Group      string      `json:"group"`
	Version    string      `json:"version"`
	Kind       string      `json:"kind"`
	Plural     string      `json:"plural"`
	Scope      string      `json:"scope"` // Namespaced | Cluster
	ShortNames []string    `json:"shortNames"`
	Columns    []CRDColumn `json:"columns"`
}

// CustomResourceRow is a slim list row for a custom resource.
type CustomResourceRow struct {
	Name      string            `json:"name"`
	Namespace string            `json:"namespace"`
	CreatedAt string            `json:"createdAt"`
	Cells     map[string]string `json:"cells"` // printer column name -> rendered value
}

// CustomResourceList is the response of the list endpoint.
type CustomResourceList struct {
	Columns []CRDColumn         `json:"columns"`
	Scope   string              `json:"scope"`
	Items   []CustomResourceRow `json:"items"`
}

func crdInfoFromObject(u *unstructured.Unstructured) (CRDInfo, bool) {
	group, _, _ := unstructured.NestedString(u.Object, "spec", "group")
	kind, _, _ := unstructured.NestedString(u.Object, "spec", "names", "kind")
	plural, _, _ := unstructured.NestedString(u.Object, "spec", "names", "plural")
	scope, _, _ := unstructured.NestedString(u.Object, "spec", "scope")
	short, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "names", "shortNames")
	versions, _, _ := unstructured.NestedSlice(u.Object, "spec", "versions")

	var chosen map[string]interface{}
	for _, v := range versions {
		vm, ok := v.(map[string]interface{})
		if !ok {
			continue
		}
		if served, _ := vm["served"].(bool); !served {
			continue
		}
		if chosen == nil {
			chosen = vm
		}
		if storage, _ := vm["storage"].(bool); storage {
			chosen = vm
			break
		}
	}
	if chosen == nil || group == "" || plural == "" {
		return CRDInfo{}, false
	}
	ver, _ := chosen["name"].(string)

	cols := []CRDColumn{}
	if raw, ok := chosen["additionalPrinterColumns"].([]interface{}); ok {
		for _, c := range raw {
			cm, ok := c.(map[string]interface{})
			if !ok {
				continue
			}
			name, _ := cm["name"].(string)
			jp, _ := cm["jsonPath"].(string)
			typ, _ := cm["type"].(string)
			if name == "" || jp == "" {
				continue
			}
			// Name/Age are always rendered by the table itself.
			if strings.EqualFold(name, "name") || strings.EqualFold(name, "age") {
				continue
			}
			cols = append(cols, CRDColumn{Name: name, Type: typ, JSONPath: jp})
		}
	}
	if short == nil {
		short = []string{}
	}
	return CRDInfo{
		Name: plural + "." + group, Group: group, Version: ver, Kind: kind,
		Plural: plural, Scope: scope, ShortNames: short, Columns: cols,
	}, true
}

// FetchCRDs lists every CRD with a served version.
func FetchCRDs(ctx context.Context, dyn dynamic.Interface) ([]CRDInfo, error) {
	list, err := dyn.Resource(crdGVR).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := make([]CRDInfo, 0, len(list.Items))
	for i := range list.Items {
		if info, ok := crdInfoFromObject(&list.Items[i]); ok {
			out = append(out, info)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Group != out[j].Group {
			return out[i].Group < out[j].Group
		}
		return out[i].Kind < out[j].Kind
	})
	return out, nil
}

// ListCRDs handles GET /api/crds.
func ListCRDs(dyn dynamic.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		out, err := FetchCRDs(r.Context(), dyn)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// lookupCRD resolves group/version/plural to a served CRD. Requiring a CRD
// keeps the endpoints from being used as a generic reader for built-in kinds
// (e.g. unmasked Secrets).
func lookupCRD(ctx context.Context, dyn dynamic.Interface, group, version, plural string) (CRDInfo, schema.GroupVersionResource, error) {
	u, err := dyn.Resource(crdGVR).Get(ctx, plural+"."+group, metav1.GetOptions{})
	if err != nil {
		return CRDInfo{}, schema.GroupVersionResource{}, fmt.Errorf("custom resource definition %s.%s not found: %w", plural, group, err)
	}
	info, ok := crdInfoFromObject(u)
	if !ok {
		return CRDInfo{}, schema.GroupVersionResource{}, fmt.Errorf("custom resource definition %s.%s has no served version", plural, group)
	}
	// Honour the requested version when it is one of the CRD's versions; the
	// printer columns come from the chosen (storage) version otherwise.
	gvr := schema.GroupVersionResource{Group: group, Version: version, Resource: plural}
	if version == "" {
		gvr.Version = info.Version
	}
	return info, gvr, nil
}

// evalJSONPath renders a CRD printer column jsonPath against an object.
func evalJSONPath(obj map[string]interface{}, expr string) string {
	jp := jsonpath.New("col").AllowMissingKeys(true)
	if err := jp.Parse("{" + expr + "}"); err != nil {
		return ""
	}
	var buf bytes.Buffer
	if err := jp.Execute(&buf, obj); err != nil {
		return ""
	}
	return buf.String()
}

// FetchCustomResources lists instances of one CRD. namespace "" = all.
func FetchCustomResources(ctx context.Context, dyn dynamic.Interface, group, version, plural, namespace string) (*CustomResourceList, error) {
	info, gvr, err := lookupCRD(ctx, dyn, group, version, plural)
	if err != nil {
		return nil, err
	}
	var list *unstructured.UnstructuredList
	if info.Scope == "Namespaced" && namespace != "" {
		list, err = dyn.Resource(gvr).Namespace(namespace).List(ctx, metav1.ListOptions{})
	} else {
		list, err = dyn.Resource(gvr).List(ctx, metav1.ListOptions{})
	}
	if err != nil {
		return nil, err
	}
	rows := make([]CustomResourceRow, 0, len(list.Items))
	for i := range list.Items {
		o := &list.Items[i]
		cells := make(map[string]string, len(info.Columns))
		for _, c := range info.Columns {
			cells[c.Name] = evalJSONPath(o.Object, c.JSONPath)
		}
		rows = append(rows, CustomResourceRow{
			Name:      o.GetName(),
			Namespace: o.GetNamespace(),
			CreatedAt: o.GetCreationTimestamp().UTC().Format("2006-01-02T15:04:05Z"),
			Cells:     cells,
		})
	}
	return &CustomResourceList{Columns: info.Columns, Scope: info.Scope, Items: rows}, nil
}

// ListCustomResources handles GET /api/custom/{group}/{version}/{plural}?namespace=
func ListCustomResources(dyn dynamic.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v := mux.Vars(r)
		out, err := FetchCustomResources(r.Context(), dyn, v["group"], v["version"], v["plural"],
			strings.TrimSpace(r.URL.Query().Get("namespace")))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// GetCustomResourceYAML handles
// GET /api/custom/{group}/{version}/{plural}/{name}/yaml?namespace=
// (read-only). Unlike /api/yaml it keeps .status, which is the useful part of
// most custom resources.
func GetCustomResourceYAML(dyn dynamic.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v := mux.Vars(r)
		ns := strings.TrimSpace(r.URL.Query().Get("namespace"))
		info, gvr, err := lookupCRD(r.Context(), dyn, v["group"], v["version"], v["plural"])
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		var obj *unstructured.Unstructured
		if info.Scope == "Namespaced" {
			if ns == "" {
				writeError(w, http.StatusBadRequest, "namespace required for "+info.Kind)
				return
			}
			obj, err = dyn.Resource(gvr).Namespace(ns).Get(r.Context(), v["name"], metav1.GetOptions{})
		} else {
			obj, err = dyn.Resource(gvr).Get(r.Context(), v["name"], metav1.GetOptions{})
		}
		if err != nil {
			writeError(w, http.StatusNotFound, "fetch failed: "+err.Error())
			return
		}
		m := obj.DeepCopy().Object
		if meta, ok := m["metadata"].(map[string]interface{}); ok {
			delete(meta, "managedFields")
		}
		yml, err := yaml.Marshal(m)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "marshal failed: "+err.Error())
			return
		}
		writeYAML(w, yml, false, ns, info.Kind, v["name"])
	}
}
