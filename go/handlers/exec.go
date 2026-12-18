package handlers

import (
	"net/http"
	"strings"
	"sync"

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
)

var upgrader = websocket.Upgrader{
	// Same-origin only: a shell in a pod must not be reachable from another
	// web page (cross-site WebSocket hijacking). The UI is served by this
	// binary, so its Origin always matches the Host it was loaded from.
	CheckOrigin: sameOrigin,
}

// ExecPod opens an interactive shell into a pod container over a WebSocket.
// GET /api/pods/exec?namespace=&name=&container=&command=
// The browser sends keystrokes as text frames and receives stdout/stderr the
// same way; it is a raw byte bridge (xterm.js on the client side).
func ExecPod(client kubernetes.Interface, restCfg *rest.Config) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !sameOrigin(r) {
			http.Error(w, "cross-origin exec refused", http.StatusForbidden)
			return
		}
		q := r.URL.Query()
		ns := strings.TrimSpace(q.Get("namespace"))
		name := strings.TrimSpace(q.Get("name"))
		container := strings.TrimSpace(q.Get("container"))
		command := strings.TrimSpace(q.Get("command"))
		if ns == "" || name == "" {
			http.Error(w, "missing namespace or name", http.StatusBadRequest)
			return
		}
		cmd := execCommand(command)

		req := client.CoreV1().RESTClient().Post().
			Resource("pods").
			Namespace(ns).
			Name(name).
			SubResource("exec").
			VersionedParams(&corev1.PodExecOptions{
				Container: container,
				Command:   cmd,
				Stdin:     true,
				Stdout:    true,
				Stderr:    true,
				TTY:       true,
			}, scheme.ParameterCodec)

		exec, err := remotecommand.NewSPDYExecutor(restCfg, "POST", req.URL())
		if err != nil {
			http.Error(w, "exec setup failed: "+err.Error(), http.StatusInternalServerError)
			return
		}

		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return // Upgrade already wrote the error
		}
		defer conn.Close()

		bridge := &wsBridge{conn: conn}
		// TTY merges stdout+stderr; pass stdout only and leave stderr nil.
		_ = exec.StreamWithContext(r.Context(), remotecommand.StreamOptions{
			Stdin:  bridge,
			Stdout: bridge,
			Tty:    true,
		})
	}
}

// execCommand defaults to a shell when the client did not request one.
func execCommand(command string) []string {
	if command == "" {
		return []string{"/bin/sh"}
	}
	return strings.Fields(command)
}

// wsBridge adapts a gorilla WebSocket to io.Reader (pod stdin from browser
// keystrokes) and io.Writer (pod output to the browser).
type wsBridge struct {
	conn *websocket.Conn
	mu   sync.Mutex // gorilla forbids concurrent writers
	buf  []byte     // leftover bytes from a frame larger than the read buffer
}

func (b *wsBridge) Read(p []byte) (int, error) {
	if len(b.buf) > 0 {
		n := copy(p, b.buf)
		b.buf = b.buf[n:]
		return n, nil
	}
	_, data, err := b.conn.ReadMessage()
	if err != nil {
		return 0, err
	}
	n := copy(p, data)
	if n < len(data) {
		b.buf = data[n:]
	}
	return n, nil
}

func (b *wsBridge) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.conn.WriteMessage(websocket.BinaryMessage, p); err != nil {
		return 0, err
	}
	return len(p), nil
}
