package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/gorilla/mux"
	"github.com/silasschroeder/licht/go/config"
	"github.com/silasschroeder/licht/go/handlers"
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
		restCfg, err = clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
			clientcmd.NewDefaultClientConfigLoadingRules(), &clientcmd.ConfigOverrides{}).ClientConfig()
		if err != nil {
			log.Fatalf("Failed to load Kubernetes config (in-cluster and kubeconfig both failed): %v", err)
		}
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

	r := mux.NewRouter()
	r.Use(recovery)
	r.Use(logging)
	r.Use(handlers.ReadOnlyGuard(appCfg.ReadOnly))

	api := r.PathPrefix("/api").Subrouter()

	api.Handle("/capabilities", handlers.Capabilities(appCfg.ReadOnly)).Methods("GET")

	api.Handle("/pods", handlers.MakeResourceHandler(client, handlers.FetchPods)).Methods("GET")
	api.Handle("/nodes", handlers.MakeResourceHandler(client, handlers.FetchNodes)).Methods("GET")
	api.Handle("/namespaces", handlers.MakeResourceHandler(client, handlers.FetchNamespaces)).Methods("GET")
	api.Handle("/services", handlers.MakeResourceHandler(client, handlers.FetchServices)).Methods("GET")
	api.Handle("/deployments", handlers.MakeResourceHandler(client, handlers.FetchDeployments)).Methods("GET")
	api.Handle("/replicasets", handlers.MakeResourceHandler(client, handlers.FetchReplicaSets)).Methods("GET")
	api.Handle("/statefulsets", handlers.MakeResourceHandler(client, handlers.FetchStatefulSets)).Methods("GET")
	api.Handle("/daemonsets", handlers.MakeResourceHandler(client, handlers.FetchDaemonSets)).Methods("GET")
	api.Handle("/jobs", handlers.MakeResourceHandler(client, handlers.FetchJobs)).Methods("GET")
	api.Handle("/cronjobs", handlers.MakeResourceHandler(client, handlers.FetchCronJobs)).Methods("GET")
	api.Handle("/persistentvolumeclaims", handlers.MakeResourceHandler(client, handlers.FetchPVCs)).Methods("GET")
	api.Handle("/persistentvolumes", handlers.MakeResourceHandler(client, handlers.FetchPVs)).Methods("GET")
	api.Handle("/ingresses", handlers.MakeResourceHandler(client, handlers.FetchIngresses)).Methods("GET")
	api.Handle("/horizontalpodautoscalers", handlers.MakeResourceHandler(client, handlers.FetchHPAs)).Methods("GET")
	api.Handle("/configmaps", handlers.MakeResourceHandler(client, handlers.FetchConfigMaps)).Methods("GET")
	api.Handle("/secrets", handlers.MakeResourceHandler(client, handlers.FetchSecrets)).Methods("GET")
	api.Handle("/serviceaccounts", handlers.MakeResourceHandler(client, handlers.FetchServiceAccounts)).Methods("GET")
	api.Handle("/roles", handlers.MakeResourceHandler(client, handlers.FetchRoles)).Methods("GET")
	api.Handle("/clusterroles", handlers.MakeResourceHandler(client, handlers.FetchClusterRoles)).Methods("GET")
	api.Handle("/rolebindings", handlers.MakeResourceHandler(client, handlers.FetchRoleBindings)).Methods("GET")
	api.Handle("/clusterrolebindings", handlers.MakeResourceHandler(client, handlers.FetchClusterRoleBindings)).Methods("GET")

	// Custom resources (read-only, dynamic client) and Helm releases (decoded
	// from release Secrets; metadata only).
	api.Handle("/crds", handlers.ListCRDs(dynClient)).Methods("GET")
	api.Handle("/custom/{group}/{version}/{plural}", handlers.ListCustomResources(dynClient)).Methods("GET")
	api.Handle("/custom/{group}/{version}/{plural}/{name}/yaml", handlers.GetCustomResourceYAML(dynClient)).Methods("GET")
	api.Handle("/helm/releases", handlers.ListHelmReleases(client)).Methods("GET")

	api.Handle("/yaml", handlers.GetYAML(client)).Methods("GET")
	api.Handle("/yaml", handlers.ApplyYAML(client)).Methods("PUT")
	api.Handle("/resource", handlers.CreateResource(client)).Methods("POST")
	api.Handle("/resource", handlers.DeleteResource(client)).Methods("DELETE")
	api.Handle("/scale", handlers.ScaleResource(client)).Methods("POST")
	api.Handle("/restart", handlers.RestartResource(client)).Methods("POST")
	api.Handle("/rollout/history", handlers.RolloutHistory(client)).Methods("GET")
	api.Handle("/rollback", handlers.RollbackDeployment(client)).Methods("POST")

	api.Handle("/watch/pods", handlers.WatchPods(client)).Methods("GET")
	api.Handle("/watch/stream", handlers.WatchAll(client)).Methods("GET")

	api.Handle("/pods/logs", handlers.StreamPodLogs(client)).Methods("GET")
	api.Handle("/pods/containers", handlers.ListPodContainers(client)).Methods("GET")
	api.Handle("/pods/exec", handlers.ExecPod(client, restCfg)).Methods("GET")

	api.Handle("/events", handlers.GetEvents(client)).Methods("GET")

	api.Handle("/ai/status", handlers.AIStatus(appCfg)).Methods("GET")
	api.Handle("/ai/chat", handlers.AIChat(client, appCfg)).Methods("POST")
	api.Handle("/metrics/pods", handlers.GetPodMetrics(metricsClient)).Methods("GET")
	api.Handle("/health/nodes", handlers.NodeHealth(client, metricsClient)).Methods("GET")

	// Serve the built frontend (static export) for everything that is not /api.
	// FRONTEND_DIR defaults to ./static in the container image.
	frontendDir := os.Getenv("FRONTEND_DIR")
	if frontendDir == "" {
		frontendDir = "./static"
	}
	r.PathPrefix("/").Handler(spaFileServer(frontendDir))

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
		if _, err := os.Stat(path); os.IsNotExist(err) {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		fs.ServeHTTP(w, r)
	})
}

