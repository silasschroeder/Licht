package main

import (
	"context"
	"net/http"

	"github.com/gorilla/mux"
	"github.com/silasschroeder/licht/go/config"
	"github.com/silasschroeder/licht/go/handlers"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

// newRouter wires every route. It is separate from main() so tests can walk the
// route table (see router_test.go) and prove the read-only guard covers it.
func newRouter(cfg *config.Config, client kubernetes.Interface, dyn dynamic.Interface, metricsClient metricsv.Interface, restCfg *rest.Config, frontendDir string) *mux.Router {
	r := mux.NewRouter()
	r.Use(recovery)
	r.Use(logging)
	r.Use(handlers.ReadOnlyGuard(cfg.ReadOnly))
	r.Use(handlers.RequireJSONWrites)

	api := r.PathPrefix("/api").Subrouter()

	api.Handle("/capabilities", handlers.Capabilities(cfg, metricsClient)).Methods("GET")

	api.Handle("/pods", handlers.MakeResourceHandler(client, handlers.FetchPods)).Methods("GET")
	api.Handle("/topology", handlers.MakeResourceHandler(client, handlers.FetchTopology)).Methods("GET")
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
	api.Handle("/storageclasses", handlers.MakeResourceHandler(client, handlers.FetchStorageClasses)).Methods("GET")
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
	api.Handle("/crds", handlers.ListCRDs(dyn)).Methods("GET")
	api.Handle("/custom/{group}/{version}/{plural}", handlers.ListCustomResources(dyn)).Methods("GET")
	api.Handle("/custom/{group}/{version}/{plural}/{name}/yaml", handlers.GetCustomResourceYAML(dyn)).Methods("GET")
	api.Handle("/helm/releases", handlers.ListHelmReleases(client)).Methods("GET")

	api.Handle("/yaml", handlers.GetYAML(client)).Methods("GET")
	api.Handle("/yaml", handlers.ApplyYAML(client)).Methods("PUT")
	api.Handle("/resource", handlers.CreateResource(client)).Methods("POST")
	api.Handle("/resource", handlers.DeleteResource(client)).Methods("DELETE")
	api.Handle("/scale", handlers.ScaleResource(client)).Methods("POST")
	api.Handle("/restart", handlers.RestartResource(client)).Methods("POST")
	api.Handle("/nodes/cordon", handlers.CordonNode(client)).Methods("POST")
	api.Handle("/nodes/drain", handlers.DrainNode(client)).Methods("POST")
	api.Handle("/rollout/history", handlers.RolloutHistory(client)).Methods("GET")
	api.Handle("/rollback", handlers.RollbackDeployment(client)).Methods("POST")

	api.Handle("/watch/pods", handlers.WatchPods(client)).Methods("GET")
	api.Handle("/watch/stream", handlers.WatchAll(client)).Methods("GET")

	api.Handle("/pods/logs", handlers.StreamPodLogs(client)).Methods("GET")
	api.Handle("/pods/containers", handlers.ListPodContainers(client)).Methods("GET")
	api.Handle("/pods/exec", handlers.ExecPod(client, restCfg)).Methods("GET")

	api.Handle("/events", handlers.GetEvents(client)).Methods("GET")
	api.Handle("/events/all", handlers.GetClusterEvents(client)).Methods("GET")

	api.Handle("/ai/status", handlers.AIStatus(cfg)).Methods("GET")
	api.Handle("/ai/chat", handlers.AIChat(client, cfg)).Methods("POST")
	// AI-ops agent: watcher + validated, dry-run, audited proposals.
	ops := handlers.NewOps(client, cfg, handlers.NewKubeWriter(client))
	if client != nil { // router_test walks routes with nil clients; no watcher there
		// Load persisted settings/audit/rollback data first (degrades to memory).
		ops.EnablePersistence(context.Background(), handlers.NewStateStore(client, cfg.StateNamespace, cfg.StateSecret, cfg.StateDir))
		go ops.Start(context.Background())
	}
	ops.Register(func(p string, h http.HandlerFunc, m ...string) { api.Handle(p, h).Methods(m...) })
	api.Handle("/metrics/pods", handlers.GetPodMetrics(metricsClient)).Methods("GET")
	api.Handle("/health/nodes", handlers.NodeHealth(client, metricsClient)).Methods("GET")

	// Serve the built frontend (static export) for everything that is not /api.
	// FRONTEND_DIR defaults to ./static in the container image.
	r.PathPrefix("/").Handler(spaFileServer(frontendDir))
	return r
}
