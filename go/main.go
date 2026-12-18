package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/silasschroeder/licht/go/config"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

var appCfg *config.Config

// Middleware: recover panics -> 500 JSON
func recovery(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func(start time.Time) {
			if rec := recover(); rec != nil {
				log.Printf("[PANIC] %s %s %v", r.Method, r.URL.Path, rec)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusInternalServerError)
				w.Write([]byte(`{"message":"internal server error"}`))
			}
		}(time.Now())
		next.ServeHTTP(w, r)
	})
}

// Basic request logging
func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		log.Printf("%s %s %s", r.Method, r.URL.Path, r.RemoteAddr)
	})
}

func main() {
	var err error
	appCfg, err = config.Load()
	if err != nil {
		log.Fatalf("Configuration error: %v", err)
	}

	// Try in-cluster first (deployed pod), fall back to kubeconfig (local dev).
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		// Default loading rules honour $KUBECONFIG, then ~/.kube/config.
		// KUBE_CONTEXT pins the context (e2e/perf set it to kind-licht-dev) instead of trusting current-context.
		restCfg, err = clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
			clientcmd.NewDefaultClientConfigLoadingRules(), &clientcmd.ConfigOverrides{CurrentContext: os.Getenv("KUBE_CONTEXT")}).ClientConfig()
		if err != nil {
			log.Fatalf("Failed to load Kubernetes config (in-cluster and kubeconfig both failed): %v", err)
		}
	}
	// client-go defaults to 5 QPS / 10 burst, which makes a node drain (one
	// eviction call per pod) take ~20s for 100 pods. Raise it modestly.
	if restCfg.QPS == 0 {
		restCfg.QPS = 50
	}
	if restCfg.Burst == 0 {
		restCfg.Burst = 100
	}
	client, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		log.Fatalf("Failed to create Kubernetes client: %v", err)
	}
	dynClient, err := dynamic.NewForConfig(restCfg)
	if err != nil {
		log.Fatalf("Failed to create dynamic client: %v", err)
	}
	// Metrics client is optional: if metrics-server is absent the handler
	// degrades to "unavailable" at request time, so a build error here is fatal
	// but a missing metrics-server is not.
	metricsClient, err := metricsv.NewForConfig(restCfg)
	if err != nil {
		log.Fatalf("Failed to create metrics client: %v", err)
	}

	frontendDir := os.Getenv("FRONTEND_DIR")
	if frontendDir == "" {
		frontendDir = "./static"
	}
	r := newRouter(appCfg, client, dynClient, metricsClient, restCfg, frontendDir)

	port := appCfg.APIPort
	log.Printf("Licht listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, r))
}

// spaFileServer serves static files from dir, falling back to index.html for
// paths that do not map to a file (client-side routing).
func spaFileServer(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := filepath.Join(dir, filepath.Clean(r.URL.Path))
		// Next static export writes /lab/treemap as lab/treemap.html (and /lab as lab.html next to the lab/ dir).
		if _, err := os.Stat(path + ".html"); err == nil && path != filepath.Clean(dir) {
			http.ServeFile(w, r, path+".html")
			return
		}
		if _, err := os.Stat(path); os.IsNotExist(err) {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		fs.ServeHTTP(w, r)
	})
}
