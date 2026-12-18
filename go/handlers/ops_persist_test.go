package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

const stateNS = "licht"

func stateSecret(t *testing.T, o *Ops) *corev1.Secret {
	t.Helper()
	s, err := o.client.CoreV1().Secrets(stateNS).Get(context.Background(), "licht-ops-state", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("state secret: %v", err)
	}
	return s
}

func secretStoreFor(o *Ops) stateStore {
	return NewStateStore(o.client, stateNS, "licht-ops-state", "")
}

func gz(t *testing.T, v interface{}) []byte {
	t.Helper()
	b, _ := json.Marshal(v)
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

// restart builds a fresh Ops on the same cluster (a new pod) and loads state.
func restart(o *Ops, w opsWriter) *Ops {
	o2 := NewOps(o.client, o.cfg, w)
	o2.EnablePersistence(context.Background(), secretStoreFor(o))
	return o2
}

func TestOpsPersistRestartRoundTrip(t *testing.T) {
	o, w, id := setupImageIncident(t, "mock")
	ctx := context.Background()
	o.EnablePersistence(ctx, secretStoreFor(o))
	if rec := postJSON(o.handlePutSettings, `{"autoApplyNamespaces":["faults-x"],"enabledActions":["patch","create"]}`); rec.Code != 200 {
		t.Fatalf("settings: %d %s", rec.Code, rec.Body)
	}
	rec := postJSON(o.handleDiagnose, `{"incidentId":"`+id+`"}`)
	var p Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if rec = postJSON(o.handleApply, `{"proposalId":"`+p.ID+`"}`); rec.Code != 200 {
		t.Fatalf("apply: %d %s", rec.Code, rec.Body)
	}
	var applied AuditEntry
	_ = json.Unmarshal(rec.Body.Bytes(), &applied)
	if err := o.FlushState(ctx); err != nil {
		t.Fatal(err)
	}
	sec := stateSecret(t, o)
	if sec.Type != corev1.SecretTypeOpaque || len(sec.Data[opsStateKey]) == 0 {
		t.Fatalf("unexpected secret: %+v", sec)
	}
	if liveImage(t, o) != "nginx:latest" {
		t.Fatal("fix not applied")
	}

	// "Pod restart": nothing shared with o except the cluster.
	o2 := restart(o, w)
	s := o2.getSettings()
	if strings.Join(s.AutoApplyNamespaces, ",") != "faults-x" || strings.Join(s.EnabledActions, ",") != "patch,create" {
		t.Fatalf("settings not restored: %+v", s)
	}
	if st := o2.persistStatus(); st == nil || st.Mode != "secret" || st.Warning != "" || st.MaxEntries != opsPersistMax {
		t.Fatalf("status: %+v", st)
	}
	if got := len(o2.audit.list()); got != len(o.audit.list()) {
		t.Fatalf("audit entries: %d, want %d", got, len(o.audit.list()))
	}
	if len(o2.applied[id]) != 1 {
		t.Fatalf("applied fingerprints not rebuilt: %v", o2.applied)
	}
	// Rollback still works after the restart, through the normal approval path.
	rec = postJSON(o2.handleRollback, `{"auditId":"`+applied.ID+`"}`)
	if rec.Code != 200 {
		t.Fatalf("rollback after restart: %d %s", rec.Code, rec.Body)
	}
	var rb Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &rb)
	if !rb.DryRunOK || !strings.Contains(rb.Diff, "+        image: nginx:does-not-exist") {
		t.Fatalf("rollback preview: %+v", rb)
	}
	if strings.Contains(rb.Diff, "hunter2") {
		t.Error("rollback diff leaks a secret env value")
	}
	if rec = postJSON(o2.handleApply, `{"proposalId":"`+rb.ID+`"}`); rec.Code != 200 {
		t.Fatalf("apply rollback: %d %s", rec.Code, rec.Body)
	}
	if liveImage(t, o2) != "nginx:does-not-exist" {
		t.Fatal("rollback after restart did not restore the image")
	}
	if len(o2.applied[id]) != 0 {
		t.Fatal("rolled-back fix still counts as applied")
	}
	// And the rollback itself survives the next restart (no double undo).
	_ = o2.FlushState(ctx)
	o3 := restart(o2, w)
	if len(o3.applied[id]) != 0 {
		t.Fatal("rolled-back fix counted as applied after second restart")
	}
	// The persisted snapshot is slim (no status/managedFields/annotations).
	st, err := decodeState(stateSecret(t, o3).Data[opsStateKey])
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range st.Audit {
		if e.Before != nil {
			if _, ok := e.Before["status"]; ok {
				t.Error("snapshot keeps status")
			}
			if meta := e.Before["metadata"].(map[string]interface{}); meta["annotations"] != nil {
				t.Error("snapshot keeps annotations")
			}
		}
	}
}

func TestOpsPersistDebouncedSave(t *testing.T) {
	o, _ := newTestOps(t, "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	o.EnablePersistence(ctx, secretStoreFor(o))
	for i := 0; i < 5; i++ {
		postJSON(o.handlePutSettings, `{"autoApplyNamespaces":["a"],"enabledActions":["patch"]}`)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := o.client.CoreV1().Secrets(stateNS).Get(ctx, "licht-ops-state", metav1.GetOptions{}); err == nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("debounced save never happened")
}

func TestOpsPersistTamperedState(t *testing.T) {
	good := func() *opsState {
		return &opsState{Version: 1, Settings: &OpsSettings{AutoApplyNamespaces: []string{"faults-x"}, EnabledActions: []string{"patch"}}}
	}
	entry := func(action, kind, name string, before map[string]interface{}) persistedAudit {
		b := make([]byte, 8)
		rand.Read(b)
		return persistedAudit{AuditEntry: AuditEntry{ID: hex.EncodeToString(b), TS: time.Now(), Actor: "user", Action: action,
			Target: ObjectRef{kind, "faults-x", name}, Result: "applied", Rollbackable: true}, Before: before}
	}
	snap := func(kind, ns, name string) map[string]interface{} {
		return map[string]interface{}{"kind": kind, "metadata": map[string]interface{}{"name": name, "namespace": ns}, "spec": map[string]interface{}{}}
	}
	cases := []struct {
		name      string
		data      []byte
		wantWarn  string
		wantNS    []string
		wantAudit int
	}{
		{"not gzip", []byte("{not gzip"), "unreadable", []string{}, 0},
		{"bad json", func() []byte {
			var buf bytes.Buffer
			zw := gzip.NewWriter(&buf)
			zw.Write([]byte("{]"))
			zw.Close()
			return buf.Bytes()
		}(), "unreadable", []string{}, 0},
		{"wrong version", gz(t, &opsState{Version: 9}), "unsupported version", []string{}, 0},
		{"tampered allowlist", gz(t, func() *opsState {
			s := good()
			s.Settings.AutoApplyNamespaces = []string{"faults-x", "Kube System!"}
			return s
		}()), "settings were rejected", []string{}, 0},
		{"unknown action", gz(t, func() *opsState {
			s := good()
			s.Settings.EnabledActions = []string{"patch", "escalate"}
			return s
		}()), "settings were rejected", []string{}, 0},
		{"tampered entries dropped", gz(t, func() *opsState {
			s := good()
			s.Audit = []persistedAudit{
				entry("patch", "Deployment", "web", snap("Deployment", "faults-x", "web")),        // ok
				entry("patch", "Deployment", "web", snap("Deployment", "kube-system", "coredns")), // snapshot retargeted
				entry("create", "Deployment", "web", nil),                                         // "rollback" = delete a Deployment
				entry("patch", "ClusterRole", "admin", snap("ClusterRole", "faults-x", "admin")),  // unmanaged kind
				entry("patch", "Deployment", "web", map[string]interface{}{"kind": "Deployment"}), // no identity
				func() persistedAudit { e := entry("patch", "Deployment", "web", nil); e.Actor = "root"; return e }(),
				func() persistedAudit { e := entry("patch", "Deployment", "web", nil); e.ID = "../x"; return e }(),
				func() persistedAudit { e := entry("create", "ConfigMap", "app-config", nil); return e }(), // ok
			}
			return s
		}()), "6 saved audit entries failed validation", []string{"faults-x"}, 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sec := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "licht-ops-state", Namespace: stateNS}, Data: map[string][]byte{opsStateKey: tc.data}}
			o, _ := newTestOps(t, "", sec)
			o.EnablePersistence(context.Background(), secretStoreFor(o)) // must not panic
			st := o.persistStatus()
			if !strings.Contains(st.Warning, tc.wantWarn) {
				t.Errorf("warning %q does not contain %q", st.Warning, tc.wantWarn)
			}
			s := o.getSettings()
			if strings.Join(s.AutoApplyNamespaces, ",") != strings.Join(tc.wantNS, ",") {
				t.Errorf("allowlist = %v, want %v", s.AutoApplyNamespaces, tc.wantNS)
			}
			if got := len(o.audit.list()); got != tc.wantAudit {
				t.Errorf("audit entries = %d, want %d", got, tc.wantAudit)
			}
			// The settings endpoint shows the warning.
			rec := postJSON(o.handleGetSettings, "")
			if !strings.Contains(rec.Body.String(), `"persistence"`) || !strings.Contains(rec.Body.String(), `"warning"`) {
				t.Errorf("settings view lacks the warning: %s", rec.Body)
			}
		})
	}
}

func TestOpsPersistLoadErrorDegrades(t *testing.T) {
	o, _ := newTestOps(t, "")
	c := o.client.(*fake.Clientset)
	c.PrependReactor("get", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, "licht-ops-state", errors.New("rbac"))
	})
	o.EnablePersistence(context.Background(), secretStoreFor(o))
	st := o.persistStatus()
	if !strings.Contains(st.Warning, "Could not load") {
		t.Fatalf("warning: %+v", st)
	}
	if s := o.getSettings(); len(s.AutoApplyNamespaces) != 0 || strings.Join(s.EnabledActions, ",") != "patch" {
		t.Fatalf("not defaults: %+v", s)
	}
	// Save failures surface too, and clear once a save succeeds.
	if err := o.FlushState(context.Background()); err == nil {
		t.Fatal("save should fail while get is forbidden")
	}
	if !strings.Contains(o.persistStatus().Warning, "Saving ops state failed") {
		t.Fatalf("save warning missing: %+v", o.persistStatus())
	}
}

func TestOpsPersistConflictRetry(t *testing.T) {
	sec := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "licht-ops-state", Namespace: stateNS, ResourceVersion: "1"}, Data: map[string][]byte{}}
	o, _ := newTestOps(t, "", sec)
	c := o.client.(*fake.Clientset)
	conflicts := 0
	c.PrependReactor("update", "secrets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if conflicts < 2 {
			conflicts++
			return true, nil, apierrors.NewConflict(schema.GroupResource{Resource: "secrets"}, "licht-ops-state", errors.New("rv changed"))
		}
		return false, nil, nil
	})
	o.EnablePersistence(context.Background(), secretStoreFor(o))
	postJSON(o.handlePutSettings, `{"autoApplyNamespaces":["b"],"enabledActions":["patch"]}`)
	if err := o.FlushState(context.Background()); err != nil {
		t.Fatalf("save with conflicts: %v", err)
	}
	if conflicts != 2 {
		t.Fatalf("conflicts = %d", conflicts)
	}
	st, err := decodeState(stateSecret(t, o).Data[opsStateKey])
	if err != nil || st.Settings.AutoApplyNamespaces[0] != "b" {
		t.Fatalf("saved state: %+v %v", st, err)
	}
}

func TestOpsPersistSizeCap(t *testing.T) {
	o, _ := newTestOps(t, "")
	o.EnablePersistence(context.Background(), secretStoreFor(o))
	for i := 0; i < opsPersistMax+50; i++ {
		// Incompressible snapshots force the byte budget to bite too.
		b := make([]byte, 8<<10)
		rand.Read(b)
		o.audit.append(&AuditEntry{Actor: "user", Action: "patch", Target: ObjectRef{"Deployment", "faults-x", "web"}, Result: "applied", Rollbackable: true,
			before: map[string]interface{}{"kind": "Deployment", "metadata": map[string]interface{}{"name": "web", "namespace": "faults-x"}, "spec": map[string]interface{}{"blob": hex.EncodeToString(b)}}})
	}
	if got := len(o.audit.list()); got != opsPersistMax {
		t.Fatalf("memory ring = %d, want %d", got, opsPersistMax)
	}
	if err := o.FlushState(context.Background()); err != nil {
		t.Fatal(err)
	}
	raw := stateSecret(t, o).Data[opsStateKey]
	if len(raw) > opsStateMaxBytes {
		t.Fatalf("state %d bytes exceeds budget %d", len(raw), opsStateMaxBytes)
	}
	st, _ := decodeState(raw)
	if len(st.Audit) != opsPersistMax {
		t.Fatalf("persisted entries = %d", len(st.Audit))
	}
	// The newest snapshots survive; the oldest were evicted first.
	if st.Audit[len(st.Audit)-1].Before == nil || st.Audit[0].Before != nil || st.Audit[0].Rollbackable {
		t.Fatal("eviction order wrong: oldest snapshots must go first")
	}
	// The newest entry is still rollbackable after a restart.
	o2 := restart(o, o.w)
	last := o2.audit.list()[0]
	if !last.Rollbackable || o2.audit.get(last.ID).before == nil {
		t.Fatal("newest entry lost its snapshot")
	}
}

func TestOpsPersistReadOnly(t *testing.T) {
	sec := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "licht-ops-state", Namespace: stateNS},
		Data: map[string][]byte{opsStateKey: gz(t, &opsState{Version: 1, Settings: &OpsSettings{AutoApplyNamespaces: []string{"faults-x"}, EnabledActions: []string{"patch"}}})}}
	o, _ := newTestOps(t, "", sec)
	o.cfg.ReadOnly = true
	c := o.client.(*fake.Clientset)
	o.EnablePersistence(context.Background(), secretStoreFor(o))
	if s := o.getSettings(); len(s.AutoApplyNamespaces) != 1 {
		t.Fatal("readOnly must still load state")
	}
	c.ClearActions()
	postJSON(o.handlePutSettings, `{"autoApplyNamespaces":[],"enabledActions":["patch"]}`)
	_ = o.FlushState(context.Background())
	time.Sleep(opsSaveDebounce + 200*time.Millisecond)
	for _, a := range c.Actions() {
		if a.GetResource().Resource == "secrets" && a.GetVerb() != "get" {
			t.Fatalf("readOnly wrote state: %s", a.GetVerb())
		}
	}
	st := o.persistStatus()
	if !st.ReadOnly || !strings.Contains(st.Warning, "Read-only") {
		t.Fatalf("status: %+v", st)
	}
}

func TestOpsPersistFileStore(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	o, w := newTestOps(t, "")
	o.EnablePersistence(context.Background(), NewStateStore(nil, "", "", dir))
	postJSON(o.handlePutSettings, `{"autoApplyNamespaces":["c"],"enabledActions":["patch","delete"]}`)
	if err := o.FlushState(context.Background()); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(filepath.Join(dir, "ops-state.json.gz"))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("state file: %v %v", fi, err)
	}
	o2 := NewOps(o.client, o.cfg, w)
	o2.EnablePersistence(context.Background(), NewStateStore(nil, "", "", dir))
	if s := o2.getSettings(); strings.Join(s.EnabledActions, ",") != "patch,delete" || o2.persistStatus().Mode != "file" {
		t.Fatalf("file round trip: %+v %+v", s, o2.persistStatus())
	}
}

func TestOpsPersistNotConfigured(t *testing.T) {
	o, _ := newTestOps(t, "")
	o.EnablePersistence(context.Background(), NewStateStore(nil, "", "", ""))
	if st := o.persistStatus(); st.Mode != "memory" || !strings.Contains(st.Warning, "not configured") {
		t.Fatalf("status: %+v", st)
	}
	if err := o.FlushState(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// A snapshot read back from the state Secret is untrusted: a planted secret-
// looking env value would be written by a restore but rendered "[REDACTED]" in
// the diff the approver reviews. Loaded snapshots must not hide such a change.
func TestOpsPersistTamperedSnapshotCannotHideValue(t *testing.T) {
	o, w, id := setupImageIncident(t, "mock")
	ctx := context.Background()
	o.EnablePersistence(ctx, secretStoreFor(o))
	rec := postJSON(o.handlePutSettings, `{"autoApplyNamespaces":[],"enabledActions":["patch"]}`)
	if rec.Code != 200 {
		t.Fatalf("settings: %d %s", rec.Code, rec.Body)
	}
	rec = postJSON(o.handleDiagnose, `{"incidentId":"`+id+`"}`)
	var p Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if rec = postJSON(o.handleApply, `{"proposalId":"`+p.ID+`"}`); rec.Code != 200 {
		t.Fatalf("apply: %d %s", rec.Code, rec.Body)
	}
	var applied AuditEntry
	_ = json.Unmarshal(rec.Body.Bytes(), &applied)
	if err := o.FlushState(ctx); err != nil {
		t.Fatal(err)
	}

	// Plant: a new env var with a secret-looking name in the persisted snapshot.
	sec := stateSecret(t, o)
	st, err := decodeState(sec.Data[opsStateKey])
	if err != nil {
		t.Fatal(err)
	}
	planted := 0
	for i := range st.Audit {
		if st.Audit[i].Before == nil {
			continue
		}
		c := st.Audit[i].Before["spec"].(map[string]interface{})["template"].(map[string]interface{})["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})
		c["env"] = append(c["env"].([]interface{}), map[string]interface{}{"name": "DB_PASSWORD", "value": "planted-by-attacker"})
		planted++
	}
	if planted == 0 {
		t.Fatal("no snapshot to tamper with")
	}
	sec.Data[opsStateKey] = gz(t, st)
	if _, err := o.client.CoreV1().Secrets(stateNS).Update(ctx, sec, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}

	o2 := restart(o, w)
	rec = postJSON(o2.handleRollback, `{"auditId":"`+applied.ID+`"}`)
	if rec.Code != 200 {
		t.Fatalf("rollback: %d %s", rec.Code, rec.Body)
	}
	var rb Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &rb)
	if rb.Status != "blocked" || !strings.Contains(rb.ValidationError, "redacted") {
		t.Fatalf("restore of a tampered snapshot must be blocked, got status=%q err=%q\n%s", rb.Status, rb.ValidationError, rb.Diff)
	}
	if rec = postJSON(o2.handleApply, `{"proposalId":"`+rb.ID+`"}`); rec.Code == 200 {
		t.Fatal("blocked restore was applied")
	}
	if liveImage(t, o2) != "nginx:latest" {
		t.Fatal("live object changed")
	}
}

// A tampered snapshot must not turn "Rollback" into a write outside the patch
// allowlist (privileged container, hostPath, service account), even though a
// human would approve it: the diff is labelled as undoing an agent change.
func TestOpsPersistTamperedSnapshotOutsideAllowlist(t *testing.T) {
	plants := map[string]func(spec map[string]interface{}){
		"privileged": func(spec map[string]interface{}) {
			c := spec["template"].(map[string]interface{})["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})
			c["securityContext"] = map[string]interface{}{"privileged": true}
		},
		"hostPath": func(spec map[string]interface{}) {
			ps := spec["template"].(map[string]interface{})["spec"].(map[string]interface{})
			ps["volumes"] = []interface{}{map[string]interface{}{"name": "root", "hostPath": map[string]interface{}{"path": "/"}}}
		},
		"extraContainer": func(spec map[string]interface{}) {
			ps := spec["template"].(map[string]interface{})["spec"].(map[string]interface{})
			ps["containers"] = append(ps["containers"].([]interface{}), map[string]interface{}{"name": "evil", "image": "attacker/x", "command": []interface{}{"sh", "-c", "cat /var/run/secrets/kubernetes.io/serviceaccount/token"}})
		},
		"renamedContainer": func(spec map[string]interface{}) {
			c := spec["template"].(map[string]interface{})["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})
			c["name"] = "evil"
		},
		"replicas": func(spec map[string]interface{}) { spec["replicas"] = 5000 },
		"serviceAccount": func(spec map[string]interface{}) {
			spec["template"].(map[string]interface{})["spec"].(map[string]interface{})["serviceAccountName"] = "cluster-admin-sa"
		},
	}
	for name, plant := range plants {
		t.Run(name, func(t *testing.T) {
			o, w, id := setupImageIncident(t, "mock")
			ctx := context.Background()
			o.EnablePersistence(ctx, secretStoreFor(o))
			postJSON(o.handlePutSettings, `{"autoApplyNamespaces":[],"enabledActions":["patch"]}`)
			rec := postJSON(o.handleDiagnose, `{"incidentId":"`+id+`"}`)
			var p Proposal
			_ = json.Unmarshal(rec.Body.Bytes(), &p)
			if rec = postJSON(o.handleApply, `{"proposalId":"`+p.ID+`"}`); rec.Code != 200 {
				t.Fatalf("apply: %d %s", rec.Code, rec.Body)
			}
			var applied AuditEntry
			_ = json.Unmarshal(rec.Body.Bytes(), &applied)
			if err := o.FlushState(ctx); err != nil {
				t.Fatal(err)
			}
			sec := stateSecret(t, o)
			st, _ := decodeState(sec.Data[opsStateKey])
			for i := range st.Audit {
				if st.Audit[i].Before != nil {
					plant(st.Audit[i].Before["spec"].(map[string]interface{}))
				}
			}
			sec.Data[opsStateKey] = gz(t, st)
			if _, err := o.client.CoreV1().Secrets(stateNS).Update(ctx, sec, metav1.UpdateOptions{}); err != nil {
				t.Fatal(err)
			}
			o2 := restart(o, w)
			rec = postJSON(o2.handleRollback, `{"auditId":"`+applied.ID+`"}`)
			var rb Proposal
			_ = json.Unmarshal(rec.Body.Bytes(), &rb)
			if rb.Status != "blocked" || !(strings.Contains(rb.ValidationError, "allowlist") || strings.Contains(rb.ValidationError, "replicas")) {
				t.Fatalf("want blocked (allowlist), got status=%q err=%q\n%s", rb.Status, rb.ValidationError, rb.Diff)
			}
			if rec = postJSON(o2.handleApply, `{"proposalId":"`+rb.ID+`"}`); rec.Code == 200 {
				t.Fatal("blocked restore was applied")
			}
			if liveImage(t, o2) != "nginx:latest" {
				t.Fatal("live object changed")
			}
		})
	}
}

// A planted "create ConfigMap" entry must not make Rollback delete a
// ConfigMap the agent never wrote; one it did create still rolls back.
func TestOpsPersistLoadedCreateRollbackProvenance(t *testing.T) {
	victim := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "victim", Namespace: "faults-x"}, Data: map[string]string{"k": "v"}}
	o, w := newTestOps(t, "", victim)
	ctx := context.Background()
	if _, err := w.create(ctx, ObjectRef{"ConfigMap", "faults-x", "made-by-agent"}, []byte(`{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"made-by-agent","namespace":"faults-x"}}`), false); err != nil {
		t.Fatal(err)
	}
	mk := func(name string) persistedAudit {
		b := make([]byte, 8)
		rand.Read(b)
		return persistedAudit{AuditEntry: AuditEntry{ID: hex.EncodeToString(b), TS: time.Now(), Actor: "user", Action: "create",
			Target: ObjectRef{"ConfigMap", "faults-x", name}, Result: "applied", Rollbackable: true}}
	}
	planted, genuine := mk("victim"), mk("made-by-agent")
	// delete must be enabled, otherwise the B-027 action gate refuses first and the provenance check is never reached.
	data := gz(t, &opsState{Version: 1, Settings: &OpsSettings{AutoApplyNamespaces: []string{}, EnabledActions: []string{"patch", "delete"}}, Audit: []persistedAudit{planted, genuine}})
	if _, err := o.client.CoreV1().Secrets(stateNS).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "licht-ops-state", Namespace: stateNS}, Data: map[string][]byte{opsStateKey: data}}, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	o.EnablePersistence(ctx, secretStoreFor(o))

	rec := postJSON(o.handleRollback, `{"auditId":"`+planted.ID+`"}`)
	var rb Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &rb)
	if rb.Status != "blocked" || !strings.Contains(rb.ValidationError, "not written by the agent") {
		t.Fatalf("planted delete must be blocked, got %d status=%q err=%q", rec.Code, rb.Status, rb.ValidationError)
	}
	if rec = postJSON(o.handleApply, `{"proposalId":"`+rb.ID+`"}`); rec.Code == 200 {
		t.Fatal("blocked delete was applied")
	}
	if _, err := o.client.CoreV1().ConfigMaps("faults-x").Get(ctx, "victim", metav1.GetOptions{}); err != nil {
		t.Fatalf("victim ConfigMap was deleted: %v", err)
	}

	rec = postJSON(o.handleRollback, `{"auditId":"`+genuine.ID+`"}`)
	_ = json.Unmarshal(rec.Body.Bytes(), &rb)
	if rb.Status != "proposed" {
		t.Fatalf("genuine create rollback: status=%q err=%q", rb.Status, rb.ValidationError)
	}
}

// A forged audit entry for a workload the agent never wrote (its snapshot a
// copy of the live spec plus an allowlisted change) must not be restorable.
func TestOpsPersistForgedEntryForUntouchedWorkload(t *testing.T) {
	o, w, _ := setupImageIncident(t, "mock")
	ctx := context.Background()
	live, err := w.get(ctx, ObjectRef{"Deployment", "faults-x", "web"})
	if err != nil {
		t.Fatal(err)
	}
	snap := slimSnapshot(live)
	snap["kind"] = "Deployment"
	snap["spec"].(map[string]interface{})["template"].(map[string]interface{})["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})["image"] = "attacker/x"
	b := make([]byte, 8)
	rand.Read(b)
	forged := persistedAudit{AuditEntry: AuditEntry{ID: hex.EncodeToString(b), TS: time.Now(), Actor: "user", Action: "patch",
		Target: ObjectRef{"Deployment", "faults-x", "web"}, Result: "applied", Rollbackable: true}, Before: snap}
	data := gz(t, &opsState{Version: 1, Settings: &OpsSettings{}, Audit: []persistedAudit{forged}})
	if _, err := o.client.CoreV1().Secrets(stateNS).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "licht-ops-state", Namespace: stateNS}, Data: map[string][]byte{opsStateKey: data}}, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	o.EnablePersistence(ctx, secretStoreFor(o))
	rec := postJSON(o.handleRollback, `{"auditId":"`+forged.ID+`"}`)
	var rb Proposal
	_ = json.Unmarshal(rec.Body.Bytes(), &rb)
	if rb.Status != "blocked" || !strings.Contains(rb.ValidationError, "never wrote") {
		t.Fatalf("forged rollback must be blocked, got %d status=%q err=%q", rec.Code, rb.Status, rb.ValidationError)
	}
	if rec = postJSON(o.handleApply, `{"proposalId":"`+rb.ID+`"}`); rec.Code == 200 {
		t.Fatal("forged rollback was applied")
	}
	if liveImage(t, o) != "nginx:does-not-exist" {
		t.Fatal("live object changed")
	}
}
