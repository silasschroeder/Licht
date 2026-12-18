// Pure logic + API calls for the AI Ops panel. Kept separate from the
// component so the approval rules and diff parsing are unit-tested.

export interface ObjectRef {
  kind: string;
  namespace: string;
  name: string;
}

export interface Incident {
  id: string;
  kind: string;
  namespace: string;
  object: ObjectRef;
  reason: string;
  evidence: string[] | null;
  pods?: string[];
  container?: string;
  missingConfigMaps?: string[];
  firstSeen: string;
  lastSeen: string;
  status: "open" | "resolved";
}

export interface Proposal {
  id: string;
  incidentId: string;
  source: "llm" | "mock" | "rules" | "rollback";
  explanation: string;
  action: "patch" | "create" | "delete" | "none" | "restore";
  target: ObjectRef;
  diff: string;
  dryRunOk: boolean;
  dryRunError?: string;
  validationError?: string;
  llmRejected?: string;
  status: "proposed" | "info" | "blocked" | "applying" | "applied" | "rejected" | "failed";
  rollbackOf?: string;
  rbacDenied?: boolean; // blocked because Licht's ServiceAccount lacks the verb
}

export interface AuditEntry {
  id: string;
  ts: string;
  actor: "user" | "agent-auto";
  incidentId?: string;
  proposalId?: string;
  action: string;
  target: ObjectRef;
  diff?: string;
  dryRun?: string;
  result: string;
  error?: string;
  rollbackOf?: string;
  rollbackable: boolean;
}

export interface OpsSettings {
  autoApplyNamespaces: string[];
  enabledActions: string[];
}

// One agent action on one kind and the three caps that must all allow it.
export interface AgentPermission {
  action: "patch" | "create" | "delete" | "restore";
  verb: string;
  kind: string;
  enabled: boolean; // ops settings (restore: always)
  granted: boolean; // Helm ops.verbs / OPS_VERBS
  rbac: boolean; // SelfSubjectAccessReview, cluster-wide
  effective: boolean;
  reason?: string;
}

// GET/PUT /api/ops/settings: the settings plus the permissions they result in.
export interface OpsSettingsView extends OpsSettings {
  verbCeiling?: string[];
  permissions?: AgentPermission[];
  persistence?: PersistStatus;
}

// Where ops state (settings, audit ring, rollback snapshots) survives restarts.
export interface PersistStatus {
  mode: "secret" | "file" | "memory";
  location?: string;
  readOnly?: boolean;
  warning?: string;
  maxEntries: number;
  lastSaved?: string;
}

// auditRetentionNote says how much of the audit log (and its rollback data)
// is kept and whether it survives a restart.
export function auditRetentionNote(p: PersistStatus | undefined): string {
  const n = p?.maxEntries || 200;
  const kept = `Only the last ${n} entries are kept; older ones are evicted, oldest first, and can no longer be rolled back.`;
  if (!p || p.mode === "memory") return `${kept} Kept in memory only: a restart clears this log and its rollback data.`;
  const where = p.mode === "secret" ? "a Kubernetes Secret" : "a local state file";
  return `${kept} Saved to ${where}${p.readOnly ? " (read-only mode: not updated)" : ""}, so rollback survives a restart.`;
}

export interface PermissionGroup {
  action: AgentPermission["action"];
  verb: string;
  rows: AgentPermission[];
}

// groupPermissions groups the matrix by action, in a stable order.
export function groupPermissions(perms: AgentPermission[] | undefined): PermissionGroup[] {
  const order: AgentPermission["action"][] = ["patch", "create", "delete", "restore"];
  return order
    .map((action) => {
      const rows = (perms || []).filter((p) => p.action === action);
      return { action, verb: rows[0]?.verb || action, rows };
    })
    .filter((g) => g.rows.length > 0);
}

// settingsBody strips the read-only view fields before a PUT.
export function settingsBody(s: OpsSettings): OpsSettings {
  return { autoApplyNamespaces: s.autoApplyNamespaces, enabledActions: s.enabledActions };
}

export type DiffLineType = "add" | "del" | "ctx" | "hunk" | "file";
export interface DiffLine {
  type: DiffLineType;
  text: string;
}

// parseDiff classifies unified-diff lines for rendering. The marker column is
// kept out of `text` so the UI can render it in its own gutter.
export function parseDiff(diff: string): DiffLine[] {
  if (!diff) return [];
  return diff
    .replace(/\n$/, "")
    .split("\n")
    .map((l): DiffLine => {
      if (l.startsWith("--- ") || l.startsWith("+++ ")) return { type: "file", text: l };
      if (l.startsWith("@@")) return { type: "hunk", text: l };
      if (l.startsWith("+")) return { type: "add", text: l.slice(1) };
      if (l.startsWith("-")) return { type: "del", text: l.slice(1) };
      return { type: "ctx", text: l.slice(1) };
    });
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((l) => l.type === "add").length,
    removed: lines.filter((l) => l.type === "del").length,
  };
}

// canApprove mirrors the server gate: only a validated proposal whose dry-run
// passed and that has a visible diff can be approved. The server re-checks.
export function canApprove(p: Proposal | null): boolean {
  return !!p && p.status === "proposed" && p.dryRunOk && p.diff.trim() !== "";
}

// approveLabel names exactly what the button will do.
export function approveLabel(p: Proposal): string {
  const t = `${p.target.kind} ${p.target.name}`;
  switch (p.action) {
    case "patch":
      return `Apply change to ${t}`;
    case "create":
      return `Create ${t}`;
    case "delete":
      return `Delete ${t}`;
    case "restore":
      return `Roll back ${t}`;
    default:
      return "Nothing to apply";
  }
}

export function toggleNamespace(list: string[], ns: string): string[] {
  return list.includes(ns) ? list.filter((n) => n !== ns) : [...list, ns].sort();
}

const ACTION_ORDER = ["patch", "create", "delete"];
export function toggleAction(list: string[], a: string): string[] {
  const next = list.includes(a) ? list.filter((x) => x !== a) : [...list, a];
  return ACTION_ORDER.filter((x) => next.includes(x));
}

const NS_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
export function validNamespace(ns: string): boolean {
  return ns.length > 0 && ns.length <= 63 && NS_RE.test(ns);
}

async function call<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `${method} ${url} failed (${res.status})`);
  return data as T;
}

export const opsApi = {
  incidents: () => call<{ incidents: Incident[] }>("/api/ops/incidents"),
  diagnose: (incidentId: string) => call<Proposal>("/api/ops/diagnose", "POST", { incidentId }),
  apply: (proposalId: string) => call<AuditEntry>("/api/ops/apply", "POST", { proposalId }),
  reject: (proposalId: string) => call<AuditEntry>("/api/ops/reject", "POST", { proposalId }),
  rollback: (auditId: string) => call<Proposal>("/api/ops/rollback", "POST", { auditId }),
  audit: () => call<{ entries: AuditEntry[] }>("/api/ops/audit"),
  settings: () => call<OpsSettingsView>("/api/ops/settings"),
  saveSettings: (s: OpsSettings) => call<OpsSettingsView>("/api/ops/settings", "PUT", settingsBody(s)),
};
