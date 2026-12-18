package handlers

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	v1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// logOptionsFromQuery validates the optional log params: previous=true,
// timestamps=true, since=<duration like 5m|1h; empty/all = no limit>,
// tail=<1..maxTail|all> (default 500). A previous container's log is finished,
// so it is not followed.
func logOptionsFromQuery(q url.Values) (*v1.PodLogOptions, error) {
	const maxTail = 100000
	opts := &v1.PodLogOptions{Follow: true}
	for _, k := range []string{"previous", "timestamps"} {
		if v := q.Get(k); v != "" && v != "true" && v != "false" {
			return nil, fmt.Errorf("invalid %s: %q", k, v)
		}
	}
	opts.Previous = q.Get("previous") == "true"
	opts.Timestamps = q.Get("timestamps") == "true"
	opts.Follow = !opts.Previous

	if v := q.Get("since"); v != "" && v != "all" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Second || d > 30*24*time.Hour {
			return nil, fmt.Errorf("invalid since: %q (use 1s..720h, e.g. 5m)", v)
		}
		secs := int64(d / time.Second)
		opts.SinceSeconds = &secs
	}

	tail := int64(500)
	switch v := q.Get("tail"); v {
	case "":
	case "all":
		tail = -1
	default:
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 1 || n > maxTail {
			return nil, fmt.Errorf("invalid tail: %q (use 1..%d or all)", v, maxTail)
		}
		tail = n
	}
	if tail > 0 {
		opts.TailLines = &tail
	}
	return opts, nil
}

// StreamPodLogs follows a pod container's logs and streams them as SSE.
// GET /api/pods/logs?namespace=<ns>&name=<pod>&container=<name>
// If container is omitted, the pod's first container is used.
func StreamPodLogs(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		q := r.URL.Query()
		ns := strings.TrimSpace(q.Get("namespace"))
		name := strings.TrimSpace(q.Get("name"))
		container := strings.TrimSpace(q.Get("container"))
		if ns == "" || name == "" {
			http.Error(w, "missing namespace or name", http.StatusBadRequest)
			return
		}
		opts, err := logOptionsFromQuery(q)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		opts.Container = container // "" = first container

		if q.Get("download") == "1" {
			downloadPodLogs(w, r, client, ns, name, opts)
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")

		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}

		req := client.CoreV1().Pods(ns).GetLogs(name, opts)

		stream, err := req.Stream(ctx)
		if err != nil {
			// Surface the reason (e.g. RBAC forbidden) as an SSE error event.
			fmt.Fprintf(w, "event: error\ndata: %s\n\n", jsonString(err.Error()))
			flusher.Flush()
			return
		}
		defer stream.Close()

		// Each log line becomes one SSE "log" event. The stream ends when the
		// context is cancelled (client disconnect) or the pod stops.
		scanner := bufio.NewScanner(stream)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for scanner.Scan() {
			if ctx.Err() != nil {
				return
			}
			fmt.Fprintf(w, "event: log\ndata: %s\n\n", jsonString(scanner.Text()))
			flusher.Flush()
		}
	}
}

var unsafeFilenameChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// downloadPodLogs serves the full log (same container/previous/timestamps/since/
// tail options as the stream) as one non-streaming text/plain attachment. It is
// independent of any on-screen buffer: the client is just handed the file.
func downloadPodLogs(w http.ResponseWriter, r *http.Request, client kubernetes.Interface, ns, name string, opts *v1.PodLogOptions) {
	opts.Follow = false
	stream, err := client.CoreV1().Pods(ns).GetLogs(name, opts).Stream(r.Context())
	if err != nil {
		code := http.StatusInternalServerError
		switch {
		case apierrors.IsForbidden(err):
			code = http.StatusForbidden
		case apierrors.IsNotFound(err):
			code = http.StatusNotFound
		case apierrors.IsBadRequest(err):
			code = http.StatusBadRequest
		}
		http.Error(w, err.Error(), code)
		return
	}
	defer stream.Close()

	file := name
	if opts.Container != "" {
		file += "-" + opts.Container
	}
	if opts.Previous {
		file += "-previous"
	}
	file = unsafeFilenameChars.ReplaceAllString(file, "_") + ".log"
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+file+`"`)
	w.Header().Set("Cache-Control", "no-store")
	io.Copy(w, stream) // headers are sent; a mid-copy error just truncates
}

// ListPodContainers returns the container names of a pod, for the log viewer's
// container selector. GET /api/pods/containers?namespace=<ns>&name=<pod>
func ListPodContainers(client kubernetes.Interface) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		ns := strings.TrimSpace(q.Get("namespace"))
		name := strings.TrimSpace(q.Get("name"))
		if ns == "" || name == "" {
			writeError(w, http.StatusBadRequest, "missing namespace or name")
			return
		}
		pod, err := client.CoreV1().Pods(ns).Get(r.Context(), name, metav1.GetOptions{})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		names := make([]string, 0, len(pod.Spec.Containers))
		for _, c := range pod.Spec.Containers {
			names = append(names, c.Name)
		}
		writeJSONList(w, names)
	}
}

// jsonString escapes a string for safe embedding in an SSE data line.
func jsonString(s string) string {
	// Replace the only characters that break SSE framing or JSON string safety.
	// SSE data must not contain raw newlines; the scanner already strips them,
	// but guard anyway. Quote via a minimal escape of backslash and quote.
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, "\"", "\\\"")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	return "\"" + s + "\""
}
