package handlers

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

// maxSelectorLen bounds the user-supplied selector (it is parsed server-side
// and forwarded to the API server).
const maxSelectorLen = 1024

type selectorKey struct{}

// ParseLabelSelector validates a Kubernetes label selector expression
// (`app=web,tier!=db`, `env in (a,b)`, `!key`). The empty string is valid and
// means "everything".
func ParseLabelSelector(s string) (string, error) {
	s = strings.TrimSpace(s)
	if len(s) > maxSelectorLen {
		return "", fmt.Errorf("label selector longer than %d characters", maxSelectorLen)
	}
	if s == "" {
		return "", nil
	}
	sel, err := labels.Parse(s)
	if err != nil {
		return "", err
	}
	return sel.String(), nil
}

// withLabelSelector carries a validated selector to the fetchers through the
// request context, so every FetchX keeps its signature.
func withLabelSelector(ctx context.Context, sel string) context.Context {
	if sel == "" {
		return ctx
	}
	return context.WithValue(ctx, selectorKey{}, sel)
}

// listOpts is what fetchers pass to List: it applies the request's label
// selector, if any.
func listOpts(ctx context.Context) metav1.ListOptions {
	sel, _ := ctx.Value(selectorKey{}).(string)
	return metav1.ListOptions{LabelSelector: sel}
}

// labelSelectorFromRequest reads ?labelSelector=; on a malformed selector it
// writes a 400 and returns ok=false.
func labelSelectorFromRequest(w http.ResponseWriter, r *http.Request) (string, bool) {
	sel, err := ParseLabelSelector(r.URL.Query().Get("labelSelector"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid labelSelector: "+err.Error())
		return "", false
	}
	return sel, true
}
