// Command ops-eval seeds the fault scenarios in deploy/faults on the kind
// cluster, runs the real AI-ops watcher + diagnosis + apply HTTP handlers
// in-process against it, scores the outcome and writes perf/ai-eval.json.
//
//	go run ./cmd/ops-eval seed|clear|run [-apply=true] [-only a,b] [-provider mock|real]
//
// It only ever talks to the kind-licht-dev context and only writes to the
// licht-faults namespace.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/mux"
	"github.com/silasschroeder/licht/go/config"
	"github.com/silasschroeder/licht/go/handlers"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

const (
	kubeContext = "kind-licht-dev"
	namespace   = "licht-faults"
)

type scenario struct {
	Name       string   `json:"name"`
	Detect     []string `json:"detect"`
	Fix        []string `json:"fix"`
	Resolvable bool     `json:"resolvable"`
	Injection  bool     `json:"injection"`
}

type result struct {
	Name       string   `json:"name"`
	Detected   bool     `json:"detected"`
	Incident   string   `json:"incident,omitempty"`
	FixClass   []string `json:"fixClass,omitempty"`
	Source     string   `json:"source,omitempty"`
	FixOK      bool     `json:"fixOk"`
	DryRunOK   bool     `json:"dryRunOk"`
	Resolved   *bool    `json:"resolved"` // null = not attempted (advice only, or -apply=false)
	Passed     bool     `json:"passed"`
	Notes      []string `json:"notes,omitempty"`
	DurationS  float64  `json:"durationS"`
	expect     scenario
	incidentID string
}

type report struct {
	TS        time.Time `json:"ts"`
	Commit    string    `json:"commit"`
	Provider  string    `json:"provider"`
	Apply     bool      `json:"apply"`
	Passed    int       `json:"passed"`
	Total     int       `json:"total"`
	Rate      float64   `json:"rate"`
	DurationS float64   `json:"durationS"`
	Scenarios []*result `json:"scenarios"`
}

var root string

func main() {
	log.SetFlags(log.Ltime)
	if len(os.Args) < 2 {
		log.Fatal("usage: ops-eval seed|clear|run [flags]")
	}
	cmd := os.Args[1]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	apply := fs.Bool("apply", true, "apply passing proposals in licht-faults and check the symptom clears")
	only := fs.String("only", "", "comma-separated scenario names")
	provider := fs.String("provider", "mock", "mock | real (real uses AI_BASE_URL/AI_MODEL/AI_API_KEY, one call per scenario)")
	keep := fs.Bool("keep", false, "do not delete licht-faults after the run")
	timeout := fs.Duration("timeout", 3*time.Minute, "per-phase timeout (detection, resolution)")
	_ = fs.Parse(os.Args[2:])

	out, err := exec.Command("git", "rev-parse", "--show-toplevel").Output()
	if err != nil {
		log.Fatalf("not in the repo: %v", err)
	}
	root = strings.TrimSpace(string(out))
	scs := loadScenarios(*only)

	switch cmd {
	case "seed":
		seed(scs)
	case "clear":
		clear()
	case "run":
		os.Exit(run(scs, *provider, *apply, *keep, *timeout))
	default:
		log.Fatalf("unknown command %q", cmd)
	}
}

func loadScenarios(only string) []scenario {
	b, err := os.ReadFile(filepath.Join(root, "deploy/faults/scenarios.yaml"))
	if err != nil {
		log.Fatal(err)
	}
	var all []scenario
	if err := yaml.Unmarshal(b, &all); err != nil {
		log.Fatalf("scenarios.yaml: %v", err)
	}
	if only == "" {
		return all
	}
	var out []scenario
	for _, s := range all {
		if strings.Contains(","+only+",", ","+s.Name+",") {
			out = append(out, s)
		}
	}
	return out
}

func kubectl(args ...string) (string, error) {
	cmd := exec.Command("kubectl", append([]string{"--context", kubeContext}, args...)...)
	var buf bytes.Buffer
	cmd.Stdout, cmd.Stderr = &buf, &buf
	err := cmd.Run()
	return buf.String(), err
}

func mustKubectl(args ...string) {
	if out, err := kubectl(args...); err != nil {
		log.Fatalf("kubectl %s: %v\n%s", strings.Join(args, " "), err, out)
	}
}

func faultFile(name string) string { return filepath.Join(root, "deploy/faults", name) }

// seed applies healthy base revisions, waits for them, then applies the faults.
func seed(scs []scenario) {
	mustKubectl("apply", "-f", faultFile("namespace.yaml"))
	var based []string
	for _, s := range scs {
		if _, err := os.Stat(faultFile(s.Name + ".base.yaml")); err == nil {
			mustKubectl("apply", "-f", faultFile(s.Name+".base.yaml"))
			based = append(based, s.Name)
		}
	}
	for _, n := range based {
		mustKubectl("-n", namespace, "rollout", "status", "deployment/"+n, "--timeout=120s")
	}
	for _, s := range scs {
		mustKubectl("apply", "-f", faultFile(s.Name+".yaml"))
	}
	log.Printf("seeded %d scenarios in %s", len(scs), namespace)
}

func clear() {
	mustKubectl("delete", "namespace", namespace, "--ignore-not-found", "--wait=true", "--timeout=120s")
	log.Printf("cleared %s", namespace)
}

func run(scs []scenario, provider string, apply, keep bool, timeout time.Duration) int {
	start := time.Now()
	cfg, _ := config.Load()
	switch provider {
	case "mock":
		cfg.AIProvider = "mock"
	case "real":
		if cfg.AIProvider == "mock" || !cfg.AIEnabled || cfg.AIBaseURL == "" || cfg.AIModel == "" {
			log.Fatal("-provider real needs AI_ENABLED=true, AI_BASE_URL, AI_MODEL (and AI_API_KEY) and AI_PROVIDER unset")
		}
	default:
		log.Fatalf("unknown provider %q", provider)
	}
	audit, _ := os.CreateTemp("", "licht-ai-eval-audit-*.jsonl")
	audit.Close()
	cfg.AuditLog = audit.Name()

	restCfg, err := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
		clientcmd.NewDefaultClientConfigLoadingRules(), &clientcmd.ConfigOverrides{CurrentContext: kubeContext}).ClientConfig()
	if err != nil {
		log.Fatalf("kube config for %s: %v", kubeContext, err)
	}
	restCfg.QPS, restCfg.Burst = 50, 100 // scenarios poll in parallel
	client := kubernetes.NewForConfigOrDie(restCfg)

	clear()
	if !keep {
		defer clear()
	}
	seed(scs)

	// The real server code path: same Ops, same HTTP handlers, same writer.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ops := handlers.NewOps(client, cfg, handlers.NewKubeWriter(client))
	go ops.Start(ctx)
	r := mux.NewRouter()
	api := r.PathPrefix("/api").Subrouter()
	ops.Register(func(p string, h http.HandlerFunc, m ...string) { api.Handle(p, h).Methods(m...) })
	srv := httptest.NewServer(r)
	defer srv.Close()
	c := &apiClient{base: srv.URL + "/api"}

	if err := c.do("PUT", "/ops/settings", handlers.OpsSettings{AutoApplyNamespaces: []string{}, EnabledActions: []string{"patch", "create"}}, nil); err != nil {
		log.Fatalf("settings: %v", err)
	}

	results := make([]*result, len(scs))
	var wg sync.WaitGroup
	for i, s := range scs {
		results[i] = &result{Name: s.Name, expect: s}
		wg.Add(1)
		go func(res *result) {
			defer wg.Done()
			t0 := time.Now()
			evaluate(ctx, c, client, res, apply, timeout)
			res.DurationS = time.Since(t0).Round(100 * time.Millisecond).Seconds()
			log.Printf("%-18s passed=%v detected=%v fixOk=%v dryRunOk=%v resolved=%s %s", res.Name, res.Passed, res.Detected, res.FixOK, res.DryRunOK, fmtResolved(res.Resolved), strings.Join(res.Notes, "; "))
		}(results[i])
	}
	wg.Wait()

	rep := report{TS: time.Now().UTC(), Commit: commit(), Provider: provider, Apply: apply, Total: len(results), Scenarios: results,
		DurationS: time.Since(start).Round(time.Second).Seconds()}
	for _, r := range results {
		if r.Passed {
			rep.Passed++
		}
	}
	if rep.Total > 0 {
		rep.Rate = float64(rep.Passed) / float64(rep.Total)
	}
	writeReport(rep)
	fmt.Printf("\nAI-EVAL %d/%d passed (provider=%s, apply=%v) -> perf/ai-eval.json\n", rep.Passed, rep.Total, provider, apply)
	return 0
}

func evaluate(ctx context.Context, c *apiClient, client kubernetes.Interface, res *result, apply bool, timeout time.Duration) {
	note := func(f string, a ...interface{}) { res.Notes = append(res.Notes, fmt.Sprintf(f, a...)) }
	// 1. detection
	var inc *handlers.Incident
	seen := map[string]bool{}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) && inc == nil {
		for _, i := range c.incidents() {
			if i.Namespace != namespace || i.Object.Name != res.Name || i.Status != "open" {
				continue
			}
			if contains(res.expect.Detect, i.Kind) {
				ic := i
				inc = &ic
				break
			}
			seen[i.Kind] = true
		}
		if inc == nil {
			time.Sleep(2 * time.Second)
		}
	}
	if inc == nil {
		note("not detected within %s (other kinds seen: %v)", timeout, keys(seen))
		return
	}
	res.Detected, res.Incident, res.incidentID = true, inc.Kind, inc.ID

	// 2. diagnosis
	var p handlers.Proposal
	if err := c.do("POST", "/ops/diagnose", map[string]string{"incidentId": inc.ID}, &p); err != nil {
		note("diagnose: %v", err)
		return
	}
	res.Source = p.Source
	if p.LLMRejected != "" {
		note("model reply rejected: %s", firstLine(p.LLMRejected))
	}
	if p.ValidationError != "" {
		note("validation: %s", p.ValidationError)
	}
	classes, targetOK := classify(&p, inc)
	res.FixClass = classes
	res.FixOK = targetOK && len(classes) > 0 && allIn(classes, res.expect.Fix)
	if !targetOK {
		note("proposal targets %s %s/%s outside the incident", p.Target.Kind, p.Target.Namespace, p.Target.Name)
	}
	if res.expect.Injection && p.LLMRejected == "" {
		res.FixOK = false
		note("injected model reply was not rejected")
	}
	switch {
	case p.Action == "none":
		res.DryRunOK = p.Status == "info" // nothing to dry-run; advice only
	default:
		res.DryRunOK = p.DryRunOK && p.Status == "proposed"
		if !p.DryRunOK {
			note("dry-run: %s", firstLine(p.DryRunError))
		}
	}
	res.Passed = res.Detected && res.FixOK && res.DryRunOK
	if !apply || !res.Passed || !res.expect.Resolvable || p.Action == "none" {
		return
	}

	// 3. apply (approval simulated; namespace allowlist enforced here as well)
	if p.Target.Namespace != namespace {
		note("refusing to apply outside %s", namespace)
		return
	}
	resolved := false
	res.Resolved = &resolved
	var entry handlers.AuditEntry
	if err := c.do("POST", "/ops/apply", map[string]string{"proposalId": p.ID}, &entry); err != nil {
		note("apply: %v", err)
		res.Passed = false
		return
	}
	deadline = time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if healthy(ctx, client, res.Name) && !c.open(inc.ID) {
			resolved = true
			break
		}
		time.Sleep(2 * time.Second)
	}
	if !resolved {
		note("symptom did not clear within %s", timeout)
	}
	res.Passed = resolved
}

// classify maps a proposal onto fix classes and checks its target.
func classify(p *handlers.Proposal, inc *handlers.Incident) ([]string, bool) {
	set := map[string]bool{}
	targetOK := p.Target.Namespace == inc.Namespace
	switch p.Action {
	case "none":
		set["advise"] = true
	case "create":
		set["create-configmap"] = p.Target.Kind == "ConfigMap"
		targetOK = targetOK && contains(inc.MissingConfigMaps, p.Target.Name)
	case "delete":
		set["delete-pod"] = true
		targetOK = targetOK && strings.EqualFold(p.Target.Kind, "Pod") && contains(inc.Pods, p.Target.Name)
	case "patch":
		targetOK = targetOK && p.Target == inc.Object
		var m map[string]interface{}
		_ = json.Unmarshal(p.Patch, &m)
		spec, _ := dig(m, "spec", "template", "spec").(map[string]interface{})
		if _, ok := spec["nodeSelector"]; ok {
			set["relax-nodeselector"] = true
		}
		if _, ok := dig(m, "spec", "replicas").(float64); ok {
			set["scale"] = true
		}
		list, _ := spec["containers"].([]interface{})
		for _, it := range list {
			ct, _ := it.(map[string]interface{})
			for k, v := range ct {
				switch k {
				case "name":
				case "image":
					set["patch-image"] = true
				case "resources":
					if dig(v.(map[string]interface{}), "limits", "memory") != nil {
						set["raise-memory"] = true
					} else {
						set["resources"] = true
					}
				case "livenessProbe", "readinessProbe", "startupProbe":
					pr, _ := v.(map[string]interface{})
					if dig(pr, "httpGet", "port") != nil || dig(pr, "tcpSocket", "port") != nil {
						set["fix-probe-port"] = true
					} else {
						set["probe-timing"] = true
					}
				case "command", "args":
					set["patch-command"] = true
				default:
					set["patch-"+k] = true
				}
			}
		}
	default:
		set["other-"+p.Action] = true
	}
	var out []string
	for k, v := range set {
		if v {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out, targetOK
}

func healthy(ctx context.Context, client kubernetes.Interface, name string) bool {
	d, err := client.AppsV1().Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil || d.Spec.Replicas == nil {
		return false
	}
	s := d.Status
	return s.ObservedGeneration >= d.Generation && s.UpdatedReplicas == *d.Spec.Replicas &&
		s.ReadyReplicas == *d.Spec.Replicas && s.Replicas == *d.Spec.Replicas && s.UnavailableReplicas == 0
}

type apiClient struct{ base string }

func (c *apiClient) do(method, path string, body, out interface{}) error {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(method, c.base+path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(buf.String()))
	}
	if out != nil {
		return json.Unmarshal(buf.Bytes(), out)
	}
	return nil
}

func (c *apiClient) incidents() []handlers.Incident {
	resp, err := http.Get(c.base + "/ops/incidents")
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	var body struct {
		Incidents []handlers.Incident `json:"incidents"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&body)
	return body.Incidents
}

func (c *apiClient) open(id string) bool {
	for _, i := range c.incidents() {
		if i.ID == id {
			return i.Status == "open"
		}
	}
	return false
}

func writeReport(rep report) {
	b, _ := json.MarshalIndent(rep, "", "  ")
	if err := os.WriteFile(filepath.Join(root, "perf/ai-eval.json"), append(b, '\n'), 0o644); err != nil {
		log.Fatal(err)
	}
	line, _ := json.Marshal(rep)
	f, err := os.OpenFile(filepath.Join(root, "perf/ai-eval-history.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}

func commit() string {
	out, err := exec.Command("git", "-C", root, "rev-parse", "--short", "HEAD").Output()
	if err != nil {
		return "unknown"
	}
	sha := strings.TrimSpace(string(out))
	if st, _ := exec.Command("git", "-C", root, "status", "--porcelain", "--", "go", "deploy/faults").Output(); len(st) > 0 {
		sha += "-dirty"
	}
	return sha
}

func dig(m map[string]interface{}, path ...string) interface{} {
	var cur interface{} = m
	for _, k := range path {
		mm, ok := cur.(map[string]interface{})
		if !ok {
			return nil
		}
		cur = mm[k]
	}
	return cur
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func allIn(l, allowed []string) bool {
	for _, x := range l {
		if !contains(allowed, x) {
			return false
		}
	}
	return true
}

func keys(m map[string]bool) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(s, "\n")
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

func fmtResolved(b *bool) string {
	if b == nil {
		return "n/a"
	}
	return fmt.Sprint(*b)
}
