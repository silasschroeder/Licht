package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
)

// ---- Ops state persistence (B-018) ----
//
// Settings, the audit ring and the rollback snapshots (pre-change objects)
// survive a restart. Snapshots are the unredacted spec Licht must write back
// on rollback, so they can hold plaintext env values: the state lives in a
// Secret (never a ConfigMap) or a 0600 file. See docs/decisions.md.

const (
	opsStateVersion  = 1
	opsStateKey      = "state.json.gz"
	opsPersistMax    = 200       // audit entries kept (memory ring and persisted), oldest evicted
	opsStateMaxBytes = 900 << 10 // compressed budget, under the 1 MiB Secret limit
	opsStateMaxRaw   = 32 << 20  // decompressed read cap (gzip bomb guard)
	opsSaveDebounce  = 500 * time.Millisecond
	opsSaveRetries   = 5
)

// stateStore reads and writes one opaque blob. Load returns (nil, nil) when
// nothing was stored yet.
type stateStore interface {
	Load(ctx context.Context) ([]byte, error)
	Save(ctx context.Context, data []byte) error
	Location() string
}

// PersistStatus is reported in GET /api/ops/settings.
type PersistStatus struct {
	Mode       string    `json:"mode"` // secret | file | memory
	Location   string    `json:"location,omitempty"`
	ReadOnly   bool      `json:"readOnly,omitempty"`
	Warning    string    `json:"warning,omitempty"`
	MaxEntries int       `json:"maxEntries"`
	LastSaved  time.Time `json:"lastSaved,omitempty"`
}

type opsState struct {
	Version  int              `json:"version"`
	Settings *OpsSettings     `json:"settings"`
	Audit    []persistedAudit `json:"audit"`
}

type persistedAudit struct {
	AuditEntry
	Before      map[string]interface{} `json:"before,omitempty"`
	Fingerprint string                 `json:"fingerprint,omitempty"`
}

type opsPersister struct {
	store    stateStore
	readOnly bool
	kick     chan struct{}

	mu        sync.Mutex
	status    PersistStatus
	loadWarn  string
	saveErr   string
	saveMu    sync.Mutex // serialises Save calls
	lastSaved time.Time
}

// NewStateStore picks the store from config: Secret in the pod namespace,
// else a file under OPS_STATE_DIR, else nil (memory only).
func NewStateStore(client kubernetes.Interface, ns, secret, dir string) stateStore {
	switch {
	case ns != "" && client != nil:
		return &secretStore{c: client, ns: ns, name: secret}
	case dir != "":
		return &fileStore{path: filepath.Join(dir, "ops-state.json.gz")}
	}
	return nil
}

// EnablePersistence loads saved state (failures degrade to memory with a
// warning, never a crash) and starts the debounced writer. Call before Start.
func (o *Ops) EnablePersistence(ctx context.Context, store stateStore) {
	p := &opsPersister{store: store, readOnly: o.cfg.ReadOnly, kick: make(chan struct{}, 1)}
	p.status = PersistStatus{Mode: "memory", MaxEntries: opsPersistMax, ReadOnly: o.cfg.ReadOnly}
	if store == nil {
		p.loadWarn = "Persistence is not configured (no POD_NAMESPACE, OPS_STATE_NAMESPACE or OPS_STATE_DIR): settings, audit log and rollback data are lost on restart."
	} else {
		p.status.Location = store.Location()
		if _, ok := store.(*secretStore); ok {
			p.status.Mode = "secret"
		} else {
			p.status.Mode = "file"
		}
		if warn := o.loadState(ctx, store); warn != "" {
			p.loadWarn = warn
			log.Printf("[ops] state: %s", warn)
		}
		if o.cfg.ReadOnly {
			p.loadWarn = strings.TrimSpace(p.loadWarn + " Read-only mode: state is loaded but never written.")
		}
	}
	o.mu.Lock()
	o.persist = p
	o.mu.Unlock()
	o.audit.onChange = o.markDirty
	if store != nil && !o.cfg.ReadOnly {
		go p.loop(ctx, o)
	}
}

// markDirty schedules a debounced save. No-op without persistence or in readOnly.
func (o *Ops) markDirty() {
	o.mu.Lock()
	p := o.persist
	o.mu.Unlock()
	if p == nil || p.store == nil || p.readOnly {
		return
	}
	nudge(p.kick)
}

func (p *opsPersister) loop(ctx context.Context, o *Ops) {
	for {
		select {
		case <-ctx.Done():
			flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = o.FlushState(flushCtx)
			cancel()
			return
		case <-p.kick:
			select { // debounce: collapse a burst of changes into one write
			case <-time.After(opsSaveDebounce):
			case <-ctx.Done():
			}
			_ = o.FlushState(ctx)
		}
	}
}

// FlushState writes the current state now (tests, shutdown, debounced loop).
func (o *Ops) FlushState(ctx context.Context) error {
	o.mu.Lock()
	p := o.persist
	o.mu.Unlock()
	if p == nil || p.store == nil || p.readOnly {
		return nil
	}
	p.saveMu.Lock()
	defer p.saveMu.Unlock()
	data, err := encodeState(o.snapshotState())
	if err == nil {
		err = p.store.Save(ctx, data)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err != nil {
		p.saveErr = "Saving ops state failed (changes are kept in memory only until a save succeeds): " + truncate(redactText(err.Error()), 300)
		log.Printf("[ops] state save failed: %v", err)
		return err
	}
	p.saveErr, p.lastSaved = "", time.Now().UTC()
	return nil
}

func (o *Ops) persistStatus() *PersistStatus {
	o.mu.Lock()
	p := o.persist
	o.mu.Unlock()
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.status
	s.Warning = strings.TrimSpace(p.loadWarn + " " + p.saveErr)
	s.LastSaved = p.lastSaved
	return &s
}

func (o *Ops) snapshotState() *opsState {
	s := o.getSettings()
	st := &opsState{Version: opsStateVersion, Settings: &s}
	o.audit.mu.Lock()
	ring := o.audit.ring
	if len(ring) > opsPersistMax {
		ring = ring[len(ring)-opsPersistMax:]
	}
	for _, e := range ring {
		before := slimSnapshot(e.before)
		if before != nil && before["kind"] == nil {
			before["kind"] = e.Target.Kind // typed GETs can come back without TypeMeta
		}
		st.Audit = append(st.Audit, persistedAudit{AuditEntry: *e, Before: before, Fingerprint: e.fingerprint})
	}
	o.audit.mu.Unlock()
	return st
}

// slimSnapshot keeps only what rollback uses (restored() writes back spec;
// identity is re-checked on load): no status, managedFields or annotations.
func slimSnapshot(obj map[string]interface{}) map[string]interface{} {
	if obj == nil {
		return nil
	}
	out := map[string]interface{}{"apiVersion": obj["apiVersion"], "kind": obj["kind"]}
	meta, _ := obj["metadata"].(map[string]interface{})
	out["metadata"] = map[string]interface{}{"name": meta["name"], "namespace": meta["namespace"]}
	if spec, ok := obj["spec"]; ok {
		out["spec"] = deepCopy(map[string]interface{}{"s": spec})["s"]
	}
	return out
}

// encodeState gzips the state; if it exceeds the size budget it drops the
// oldest rollback snapshots first, then the oldest entries.
func encodeState(st *opsState) ([]byte, error) {
	for {
		b, err := json.Marshal(st)
		if err != nil {
			return nil, err
		}
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		_, _ = zw.Write(b)
		if err := zw.Close(); err != nil {
			return nil, err
		}
		if buf.Len() <= opsStateMaxBytes {
			return buf.Bytes(), nil
		}
		// Drop roughly the overshoot fraction per pass (one pass per byte of
		// overshoot would re-encode hundreds of times).
		over := (buf.Len()-opsStateMaxBytes)*len(st.Audit)/buf.Len() + 1
		if !dropOldestSnapshots(st, over) {
			if len(st.Audit) == 0 {
				return nil, fmt.Errorf("ops state does not fit in %d bytes", opsStateMaxBytes)
			}
			n := len(st.Audit) / 10
			if n == 0 {
				n = 1
			}
			st.Audit = st.Audit[n:]
		}
	}
}

func dropOldestSnapshots(st *opsState, n int) bool {
	dropped := 0
	for i := range st.Audit {
		if st.Audit[i].Before != nil {
			st.Audit[i].Before, st.Audit[i].Rollbackable = nil, false
			if dropped++; dropped >= n {
				break
			}
		}
	}
	return dropped > 0
}

// loadState reads, validates and installs persisted state. It returns a
// human-readable warning ("" if all good). Nothing in here can crash startup.
func (o *Ops) loadState(ctx context.Context, store stateStore) string {
	lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	raw, err := store.Load(lctx)
	if err != nil {
		return "Could not load saved ops state, running with in-memory defaults: " + truncate(redactText(err.Error()), 300)
	}
	if raw == nil {
		return ""
	}
	st, err := decodeState(raw)
	if err != nil {
		return "Saved ops state is unreadable and was ignored (defaults in use; the next change overwrites it): " + err.Error()
	}
	var warns []string
	settings := defaultOpsSettings()
	if st.Settings != nil {
		s := *st.Settings
		if err := validateOpsSettings(&s); err != nil {
			warns = append(warns, "Saved settings were rejected ("+err.Error()+"); safe defaults in use.")
		} else {
			settings = s
		}
	}
	var entries []*AuditEntry
	rejected := 0
	audit := st.Audit
	if len(audit) > opsPersistMax {
		audit = audit[len(audit)-opsPersistMax:]
	}
	for i := range audit {
		e, err := validatePersistedAudit(&audit[i])
		if err != nil {
			rejected++
			continue
		}
		entries = append(entries, e)
	}
	if rejected > 0 {
		warns = append(warns, fmt.Sprintf("%d saved audit entries failed validation and were dropped.", rejected))
	}
	applied := rebuildApplied(entries)
	o.mu.Lock()
	o.settings = settings
	o.applied = applied
	o.mu.Unlock()
	o.audit.mu.Lock()
	o.audit.ring = entries
	o.audit.mu.Unlock()
	return strings.Join(warns, " ")
}

func decodeState(raw []byte) (*opsState, error) {
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("not gzip")
	}
	b, err := io.ReadAll(io.LimitReader(zr, opsStateMaxRaw+1))
	if err != nil {
		return nil, fmt.Errorf("corrupt gzip")
	}
	if len(b) > opsStateMaxRaw {
		return nil, fmt.Errorf("decompressed state larger than %d bytes", opsStateMaxRaw)
	}
	var st opsState
	if err := json.Unmarshal(b, &st); err != nil {
		return nil, fmt.Errorf("invalid JSON")
	}
	if st.Version != opsStateVersion {
		return nil, fmt.Errorf("unsupported version %d", st.Version)
	}
	return &st, nil
}

var (
	persistedIDRe   = regexp.MustCompile(`^[0-9a-f]{16}$`)
	persistedIncRe  = regexp.MustCompile(`^[0-9a-f]{12}$`)
	persistedKinds  = map[string]bool{"Deployment": true, "StatefulSet": true, "DaemonSet": true, "Pod": true, "ConfigMap": true}
	persistedAction = map[string]bool{"patch": true, "create": true, "delete": true, "restore": true, "reject": true, "settings": true}
)

// validatePersistedAudit re-checks an entry from storage as untrusted input.
// Rollback from a loaded entry writes to the cluster (after a human approves
// a fresh dry-run + diff), so the snapshot must describe exactly the audited
// target: same kind, namespace and name, of a kind the agent manages.
func validatePersistedAudit(pa *persistedAudit) (*AuditEntry, error) {
	e := pa.AuditEntry
	if !persistedIDRe.MatchString(e.ID) || e.TS.IsZero() {
		return nil, errors.New("bad id/ts")
	}
	if e.Actor != "user" && e.Actor != "agent-auto" {
		return nil, errors.New("bad actor")
	}
	if !persistedAction[e.Action] {
		return nil, errors.New("bad action")
	}
	for _, id := range []string{e.ProposalID, e.RollbackOf} {
		if id != "" && !persistedIDRe.MatchString(id) {
			return nil, errors.New("bad reference")
		}
	}
	if e.IncidentID != "" && !persistedIncRe.MatchString(e.IncidentID) {
		return nil, errors.New("bad incident id")
	}
	if e.Action != "settings" {
		t := e.Target
		if !persistedKinds[t.Kind] || len(validation.IsDNS1123Label(t.Namespace)) > 0 || len(validation.IsDNS1123Subdomain(t.Name)) > 0 {
			return nil, errors.New("bad target")
		}
	}
	if e.Result != "applied" && e.Result != "failed" && e.Result != "rejected" && e.Action != "settings" {
		return nil, errors.New("bad result")
	}
	e.Diff, e.Error, e.DryRun, e.Result = truncate(e.Diff, 64<<10), truncate(e.Error, 1000), truncate(e.DryRun, 1000), truncate(e.Result, 300)
	// The fingerprint is the canonical applied change; it only ever blocks a
	// repeat auto-apply (fail-safe direction), so a length bound is enough.
	if len(pa.Fingerprint) > maxPatchBytes+maxManifestBytes || (pa.Fingerprint != "" && !strings.HasPrefix(pa.Fingerprint, e.Action+"|")) {
		return nil, errors.New("bad fingerprint")
	}
	e.fingerprint = pa.Fingerprint
	e.loaded = true
	if e.Rollbackable {
		if e.Result != "applied" {
			return nil, errors.New("rollbackable entry was not applied")
		}
		switch {
		case pa.Before == nil:
			// Rolling back a create deletes the object: only a ConfigMap the
			// agent created qualifies.
			if e.Action != "create" || e.Target.Kind != "ConfigMap" {
				return nil, errors.New("rollback without snapshot")
			}
		default:
			if e.Action != "patch" && e.Action != "restore" {
				return nil, errors.New("snapshot on non-patch entry")
			}
			if !patchableKinds[strings.ToLower(e.Target.Kind)] {
				return nil, errors.New("snapshot of unmanaged kind")
			}
			meta, _ := pa.Before["metadata"].(map[string]interface{})
			kind, _ := pa.Before["kind"].(string)
			name, _ := meta["name"].(string)
			ns, _ := meta["namespace"].(string)
			if kind != e.Target.Kind || name != e.Target.Name || ns != e.Target.Namespace {
				return nil, errors.New("snapshot does not match target")
			}
			if _, ok := pa.Before["spec"].(map[string]interface{}); !ok {
				return nil, errors.New("snapshot without spec")
			}
			e.before = pa.Before
		}
	} else if pa.Before != nil {
		return nil, errors.New("snapshot on non-rollbackable entry")
	}
	return &e, nil
}

// rebuildApplied restores the "a fix was already applied" memory that stops
// auto-apply from repeating itself, minus fixes a human rolled back.
func rebuildApplied(entries []*AuditEntry) map[string][]string {
	undone := map[string]bool{}
	for _, e := range entries {
		if e.Action == "restore" && e.Result == "applied" {
			undone[e.RollbackOf] = true
		}
	}
	out := map[string][]string{}
	for _, e := range entries {
		if e.Result == "applied" && e.Action != "restore" && e.IncidentID != "" && e.fingerprint != "" && !undone[e.ID] && len(out[e.IncidentID]) < 20 {
			out[e.IncidentID] = append(out[e.IncidentID], e.fingerprint)
		}
	}
	return out
}

// ---- Secret store (optimistic concurrency on resourceVersion) ----

type secretStore struct {
	c    kubernetes.Interface
	ns   string
	name string
}

func (s *secretStore) Location() string { return "secret " + s.ns + "/" + s.name }

func (s *secretStore) Load(ctx context.Context) ([]byte, error) {
	sec, err := s.c.CoreV1().Secrets(s.ns).Get(ctx, s.name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return sec.Data[opsStateKey], nil
}

func (s *secretStore) Save(ctx context.Context, data []byte) error {
	var err error
	for i := 0; i < opsSaveRetries; i++ {
		var sec *corev1.Secret
		sec, err = s.c.CoreV1().Secrets(s.ns).Get(ctx, s.name, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			_, err = s.c.CoreV1().Secrets(s.ns).Create(ctx, &corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{Name: s.name, Namespace: s.ns, Labels: map[string]string{"app.kubernetes.io/managed-by": "licht", "app.kubernetes.io/component": "ops-state"}},
				Type:       corev1.SecretTypeOpaque,
				Data:       map[string][]byte{opsStateKey: data},
			}, metav1.CreateOptions{})
			if apierrors.IsAlreadyExists(err) {
				continue // raced another replica: update instead
			}
			return err
		}
		if err != nil {
			return err
		}
		// Update carries the resourceVersion we read: a concurrent writer
		// makes it fail with Conflict and we re-read and retry.
		sec = sec.DeepCopy()
		sec.Data = map[string][]byte{opsStateKey: data}
		_, err = s.c.CoreV1().Secrets(s.ns).Update(ctx, sec, metav1.UpdateOptions{})
		if !apierrors.IsConflict(err) {
			return err
		}
	}
	return fmt.Errorf("gave up after %d conflicts: %w", opsSaveRetries, err)
}

// ---- File store (local dev; never inside the repo, see OPS_STATE_DIR) ----

type fileStore struct{ path string }

func (f *fileStore) Location() string { return "file " + f.path }

func (f *fileStore) Load(context.Context) ([]byte, error) {
	b, err := os.ReadFile(f.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(b) > opsStateMaxBytes*2 {
		return nil, fmt.Errorf("state file larger than %d bytes", opsStateMaxBytes*2)
	}
	return b, nil
}

func (f *fileStore) Save(_ context.Context, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(f.path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(f.path), ".ops-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), f.path)
}

// ---- Restores from persisted snapshots (untrusted input) ----

// opsFieldManager is the fieldManager of every agent write (kubeWriter.req).
const opsFieldManager = "licht-ai-ops"

// loadedRestoreBlock bounds a rollback built from a snapshot read back from
// persisted state. Anyone able to edit the state Secret could otherwise turn
// "Rollback" into an arbitrary write (a privileged container, a hostPath
// volume, a new service account, or deleting any ConfigMap) that a human
// approves believing it only undoes an agent change. A genuine rollback only
// reverts what an allowlisted agent change touched, so:
//   - restore: live and snapshot spec must be identical outside the patch
//     allowlist (workloadSchema);
//   - delete of a created ConfigMap: the live object must carry the agent's
//     fieldManager, i.e. the agent really wrote it.
//
// It returns "" when allowed. In-memory snapshots are exempt: they are the
// object exactly as this process read it.
func loadedRestoreBlock(p *Proposal, live map[string]interface{}) string {
	if p.Action != "restore" || !p.restoreLoaded {
		return ""
	}
	if p.restore == nil {
		if !managedBy(live, opsFieldManager) {
			return "this rollback comes from saved state and would delete " + p.Target.Kind + " " + p.Target.Name + ", which was not written by the agent; delete it manually if intended"
		}
		return ""
	}
	if !managedBy(live, opsFieldManager) {
		return "this rollback comes from saved state but the agent never wrote " + p.Target.Kind + " " + p.Target.Name + "; roll back manually if intended"
	}
	kind := strings.ToLower(p.Target.Kind)
	sc := restoreCompareSchema(kind)
	if sc == nil {
		return "restore of kind " + p.Target.Kind + " from saved state is not allowed"
	}
	rs, _ := p.restore["spec"].(map[string]interface{})
	ls, _ := live["spec"].(map[string]interface{})
	if r, ok := rs["replicas"]; ok {
		lr := ls["replicas"]
		if n, isNum := r.(float64); (!isNum || n < 0 || n > maxReplicas) && !reflect.DeepEqual(r, lr) {
			return fmt.Sprintf("this rollback comes from saved state and sets replicas outside 0..%d", maxReplicas)
		}
	}
	l := stripAllowed(deepCopy(map[string]interface{}{"s": live["spec"]})["s"], sc)
	s := stripAllowed(deepCopy(map[string]interface{}{"s": p.restore["spec"]})["s"], sc)
	if !reflect.DeepEqual(l, s) {
		return "this rollback comes from saved state and would change spec fields outside the agent's patch allowlist; it cannot be applied by the agent (roll back manually)"
	}
	return ""
}

// restoreCompareSchema is the patch allowlist for kind, except that a
// container's name is not stripped: patches can only touch existing
// containers, so a restore must keep the same containers in the same order.
func restoreCompareSchema(kind string) map[string]interface{} {
	if !patchableKinds[kind] {
		return nil
	}
	sc := deepCopy(workloadSchema(kind))["spec"].(map[string]interface{})
	ps := sc["template"].(map[string]interface{})["spec"].(map[string]interface{})
	cs := ps["containers"].([]interface{})[0].(map[string]interface{})
	delete(cs, "name")
	return sc
}

// stripAllowed removes every path the schema allowlists, leaving what an
// agent patch could never have changed. Empty objects left behind are dropped
// so a field added by the patch (e.g. a new probe) does not count.
func stripAllowed(v interface{}, schema interface{}) interface{} {
	switch sc := schema.(type) {
	case bool:
		if sc {
			return nil
		}
	case map[string]interface{}:
		m, ok := v.(map[string]interface{})
		if !ok {
			return v
		}
		out := make(map[string]interface{}, len(m))
		for k, child := range m {
			sub, listed := sc[k]
			if !listed {
				out[k] = child
				continue
			}
			r := stripAllowed(child, sub)
			if r == nil {
				continue
			}
			if rm, ok := r.(map[string]interface{}); ok && len(rm) == 0 {
				if _, wasMap := child.(map[string]interface{}); wasMap {
					continue
				}
			}
			out[k] = r
		}
		return out
	case []interface{}:
		list, ok := v.([]interface{})
		if !ok || len(sc) == 0 {
			return v
		}
		out := make([]interface{}, 0, len(list))
		for _, item := range list {
			r := stripAllowed(item, sc[0])
			if rm, ok := r.(map[string]interface{}); ok && len(rm) == 0 {
				continue // fully allowlisted item (e.g. an env var the patch added)
			}
			out = append(out, r)
		}
		return out
	}
	return v
}

func managedBy(obj map[string]interface{}, manager string) bool {
	meta, _ := obj["metadata"].(map[string]interface{})
	mfs, _ := meta["managedFields"].([]interface{})
	for _, mf := range mfs {
		if m, _ := mf.(map[string]interface{}); m != nil && m["manager"] == manager {
			return true
		}
	}
	return false
}
