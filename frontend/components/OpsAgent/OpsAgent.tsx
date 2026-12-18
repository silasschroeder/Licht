"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AuditEntry,
  Incident,
  OpsSettings,
  OpsSettingsView,
  auditRetentionNote,
  Proposal,
  approveLabel,
  canApprove,
  diffStats,
  groupPermissions,
  opsApi,
  parseDiff,
  toggleAction,
  toggleNamespace,
} from "./opsLogic";
import styles from "./OpsAgent.module.css";

const POLL_MS = 5000;
const ACTIONS: { key: string; label: string; hint: string }[] = [
  { key: "patch", label: "Patch workloads", hint: "image, resources, probes, scheduling" },
  { key: "create", label: "Create ConfigMaps", hint: "only ones a pod reports missing" },
  { key: "delete", label: "Delete pods", hint: "only pods of the incident" },
];

const KIND_LABEL: Record<string, string> = {
  CrashLoopBackOff: "Crash loop",
  OOMKilled: "Out of memory",
  ImagePullBackOff: "Image pull failed",
  Unschedulable: "Cannot be scheduled",
  RolloutFailed: "Rollout stuck",
  ProbeFailing: "Failing probe",
  CreateContainerConfigError: "Missing config",
};

function ago(ts: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export function OpsAgent() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [settings, setSettings] = useState<OpsSettingsView | null>(null);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [inc, au] = await Promise.all([opsApi.incidents(), opsApi.audit()]);
      setIncidents(inc.incidents || []);
      setAudit(au.entries || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    opsApi.settings().then(setSettings).catch((e) => setError(e.message));
    fetch("/api/namespaces")
      .then((r) => (r.ok ? r.json() : []))
      .then((list: { name: string }[]) => setNamespaces((list || []).map((n) => n.name).sort()))
      .catch(() => setNamespaces([]));
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  const open = incidents.filter((i) => i.status === "open");
  const resolved = incidents.filter((i) => i.status !== "open");
  const current = incidents.find((i) => i.id === selected) || null;

  const run = async <T,>(label: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const diagnose = async (id: string) => {
    setSelected(id);
    setProposal(null);
    const p = await run("diagnose", () => opsApi.diagnose(id));
    if (p) setProposal(p);
  };

  const approve = async () => {
    if (!proposal) return;
    const e = await run("apply", () => opsApi.apply(proposal.id));
    if (e) {
      setProposal({ ...proposal, status: "applied" });
      setNotice(`Applied to ${proposal.target.kind} ${proposal.target.name}. Recorded in the audit log.`);
    }
  };

  const reject = async () => {
    if (!proposal) return;
    const e = await run("reject", () => opsApi.reject(proposal.id));
    if (e) {
      setProposal({ ...proposal, status: "rejected" });
      setNotice("Proposal rejected. Nothing was changed.");
    }
  };

  const rollback = async (entry: AuditEntry) => {
    setSelected(null);
    setProposal(null);
    const p = await run("rollback", () => opsApi.rollback(entry.id));
    if (p) setProposal(p);
  };

  const saveSettings = async (next: OpsSettings) => {
    const s = await run("settings", () => opsApi.saveSettings(next));
    if (s) setSettings(s);
  };

  return (
    <div className={styles.page} data-testid="ops-panel">
      <header className={styles.intro}>
        <p className={styles.lede}>
          Watches the cluster for crash loops, OOM kills, image pull failures, unschedulable pods,
          stuck rollouts and failing probes. Every fix is dry-run on the server and shown as a diff
          before anything is written.
        </p>
      </header>

      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className={styles.notice} role="status">
          {notice}
        </div>
      )}

      {settings?.persistence?.warning && (
        <p className={styles.warn} role="alert" data-testid="ops-persist-warning">
          {settings.persistence.warning}
        </p>
      )}

      <div className={styles.desk}>
        <section className={styles.queue} aria-label="Detected problems">
          <h3 className={styles.heading}>
            Problems <span className={styles.count}>{open.length}</span>
          </h3>
          {!loaded && <p className={styles.empty}>Loading…</p>}
          {loaded && open.length === 0 && (
            <p className={styles.empty}>Nothing is failing right now. New problems appear here within seconds.</p>
          )}
          <ul className={styles.list}>
            {open.map((i) => (
              <li key={i.id}>
                <button
                  className={`${styles.incident} ${selected === i.id ? styles.incidentActive : ""}`}
                  onClick={() => diagnose(i.id)}
                  disabled={busy === "diagnose"}
                  aria-pressed={selected === i.id}
                >
                  <span className={styles.incidentKind}>{KIND_LABEL[i.kind] || i.kind}</span>
                  <span className={styles.incidentTarget}>
                    {i.object.kind} <strong>{i.object.name}</strong>
                  </span>
                  <span className={styles.incidentMeta}>
                    {i.namespace}, since {ago(i.firstSeen)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {resolved.length > 0 && (
            <details className={styles.resolved}>
              <summary>{resolved.length} resolved in the last hour</summary>
              <ul className={styles.list}>
                {resolved.map((i) => (
                  <li key={i.id} className={styles.resolvedItem}>
                    {KIND_LABEL[i.kind] || i.kind}: {i.object.kind} {i.object.name} ({i.namespace})
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        <section className={styles.workspace} aria-label="Proposed fix">
          {!proposal && busy !== "diagnose" && busy !== "rollback" && (
            <div className={styles.placeholder}>
              <p>Pick a problem to get a diagnosis and a proposed fix.</p>
              <p className={styles.small}>Nothing is written until you approve the diff.</p>
            </div>
          )}
          {(busy === "diagnose" || busy === "rollback") && (
            <div className={styles.placeholder}>
              <p>{busy === "rollback" ? "Preparing rollback…" : "Diagnosing…"}</p>
            </div>
          )}
          {proposal && (
            <ProposalView
              proposal={proposal}
              incident={current}
              busy={busy}
              onApprove={approve}
              onReject={reject}
            />
          )}
        </section>
      </div>

      <div className={styles.lower}>
        <section className={styles.panel} aria-label="Audit log">
          <h3 className={styles.heading}>Audit log</h3>
          <p className={styles.small} data-testid="ops-audit-retention">
            {auditRetentionNote(settings?.persistence)}
          </p>
          {audit.length === 0 ? (
            <p className={styles.empty}>No changes yet. Every write, rejection and settings change is recorded here.</p>
          ) : (
            <ol className={styles.timeline}>
              {audit.map((e) => (
                <li key={e.id} className={styles.entry} data-result={e.result}>
                  <span className={styles.dot} aria-hidden />
                  <div className={styles.entryBody}>
                    <div className={styles.entryLine}>
                      <span className={styles.entryAction}>{entryTitle(e)}</span>
                      <time className={styles.entryTime} dateTime={e.ts} title={e.ts}>
                        {ago(e.ts)}
                      </time>
                    </div>
                    <div className={styles.entryMeta}>
                      {e.actor === "agent-auto" ? "Applied automatically" : "By you"}
                      {e.result === "failed" && e.error ? `, failed: ${e.error}` : ""}
                      {e.rollbackOf ? ", rollback" : ""}
                    </div>
                  </div>
                  {e.rollbackable && e.result === "applied" && (
                    <button
                      className={styles.ghost}
                      onClick={() => rollback(e)}
                      disabled={!!busy}
                    >
                      Roll back
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className={styles.panel} aria-label="Agent permissions">
          <h3 className={styles.heading}>What the agent may do</h3>
          {!settings ? (
            <p className={styles.empty}>Loading…</p>
          ) : (
            <>
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Allowed changes</legend>
                {ACTIONS.map((a) => (
                  <label key={a.key} className={styles.check}>
                    <input
                      type="checkbox"
                      checked={settings.enabledActions.includes(a.key)}
                      disabled={!!busy}
                      onChange={() =>
                        saveSettings({ ...settings, enabledActions: toggleAction(settings.enabledActions, a.key) })
                      }
                    />
                    <span>
                      {a.label}
                      <span className={styles.small}> {a.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Apply without asking in</legend>
                <p className={styles.small}>
                  Off everywhere by default. Deletes always wait for you.
                </p>
                {namespaces.length === 0 && <p className={styles.small}>No namespaces found.</p>}
                <div className={styles.chips}>
                  {namespaces.map((ns) => {
                    const on = settings.autoApplyNamespaces.includes(ns);
                    return (
                      <button
                        key={ns}
                        className={`${styles.chip} ${on ? styles.chipOn : ""}`}
                        aria-pressed={on}
                        disabled={!!busy}
                        onClick={() =>
                          saveSettings({ ...settings, autoApplyNamespaces: toggleNamespace(settings.autoApplyNamespaces, ns) })
                        }
                      >
                        {ns}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <PermissionMatrix settings={settings} />
            </>
          )}
        </section>
      </div>
    </div>
  );
}

const ACTION_TITLE: Record<string, string> = {
  patch: "Patch",
  create: "Create",
  delete: "Delete",
  restore: "Roll back",
};

// PermissionMatrix shows, per agent action and kind, the three caps that must
// all allow it: your settings, the install's ops.verbs, and real RBAC.
function PermissionMatrix({ settings }: { settings: OpsSettingsView }) {
  const groups = groupPermissions(settings.permissions);
  if (groups.length === 0) return null;
  const cell = (ok: boolean, yes: string, no: string) => (
    <td className={ok ? styles.permYes : styles.permNo}>
      <span aria-hidden>{ok ? "✓" : "✕"}</span>
      <span className={styles.srOnly}>{ok ? yes : no}</span>
    </td>
  );
  return (
    <div className={styles.permBlock} data-testid="ops-permissions">
      <h4 className={styles.legend}>Effective permissions</h4>
      <p className={styles.small}>
        A change is possible only when your settings, the install&apos;s <code>ops.verbs</code> and the
        ServiceAccount&apos;s RBAC all allow it. RBAC is checked cluster-wide here and again for the exact
        namespace before every write.
      </p>
      <table className={styles.permTable}>
        <thead>
          <tr>
            <th scope="col">Change</th>
            <th scope="col" title="Allowed changes above (rollback is always on)">Settings</th>
            <th scope="col" title="Helm value ops.verbs (OPS_VERBS)">Install</th>
            <th scope="col" title="SelfSubjectAccessReview for Licht's ServiceAccount">RBAC</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.action}>
            {g.rows.map((p, i) => (
              <tr key={p.kind} className={p.effective ? undefined : styles.permRowOff}>
                <th scope="row">
                  {i === 0 && <span className={styles.permAction}>{ACTION_TITLE[g.action] || g.action}</span>}
                  <span className={styles.permKind}>
                    {p.kind} <span className={styles.permVerb}>{p.verb}</span>
                  </span>
                </th>
                {cell(p.enabled, "enabled", "disabled")}
                {cell(p.granted, "granted", "not granted")}
                {p.granted ? (
                  cell(p.rbac, "permitted", "not permitted")
                ) : (
                  <td className={styles.permSkip} title="Not checked: the install does not grant this verb">
                    <span aria-hidden>–</span>
                    <span className={styles.srOnly}>not checked</span>
                  </td>
                )}
                <td className={p.effective ? styles.permOk : styles.permBlocked} title={p.reason}>
                  {p.effective ? "Allowed" : p.reason ? capitalise(p.reason) : "Blocked"}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function entryTitle(e: AuditEntry): string {
  const t = e.target?.name ? `${e.target.kind} ${e.target.namespace}/${e.target.name}` : "";
  switch (e.action) {
    case "settings":
      return "Changed agent permissions";
    case "reject":
      return `Rejected fix for ${t}`;
    case "restore":
      return `Rolled back ${t}`;
    case "patch":
      return `Patched ${t}`;
    case "create":
      return `Created ${t}`;
    case "delete":
      return `Deleted ${t}`;
    default:
      return `${e.action} ${t}`;
  }
}

const SOURCE_LABEL: Record<string, string> = {
  llm: "AI model",
  mock: "Mock AI (offline)",
  rules: "Built-in rules",
  rollback: "Rollback",
};

function ProposalView({
  proposal: p,
  incident,
  busy,
  onApprove,
  onReject,
}: {
  proposal: Proposal;
  incident: Incident | null;
  busy: string | null;
  onApprove: () => void;
  onReject: () => void;
}) {
  const lines = useMemo(() => parseDiff(p.diff), [p.diff]);
  const stats = diffStats(lines);
  const hasWrite = p.action !== "none";
  const gates = [
    { ok: !p.validationError || !!p.rbacDenied, label: "Passes the action allowlist", detail: p.validationError },
    ...(p.rbacDenied
      ? [{ ok: false, label: "Licht's ServiceAccount may do this", detail: p.validationError }]
      : []),
    { ok: hasWrite ? p.dryRunOk : false, label: "Server dry-run succeeded", detail: p.dryRunError },
    { ok: p.diff.trim() !== "", label: "Diff shown below" },
  ];

  return (
    <article className={styles.proposal} data-testid="ops-proposal">
      <div className={styles.proposalHead}>
        <h3 className={styles.proposalTitle}>
          {p.target.kind} {p.target.namespace}/{p.target.name}
        </h3>
        <span className={styles.source}>{SOURCE_LABEL[p.source] || p.source}</span>
      </div>
      <p className={styles.explanation}>{p.explanation}</p>
      {p.llmRejected && (
        <p className={styles.warn}>
          The model&apos;s answer was discarded ({p.llmRejected}). Showing the built-in rule instead.
        </p>
      )}
      {incident?.evidence && incident.evidence.length > 0 && (
        <details className={styles.evidence}>
          <summary>Evidence ({incident.evidence.length})</summary>
          <ul>
            {incident.evidence.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </details>
      )}

      {hasWrite && (
        <>
          <ul className={styles.gates} aria-label="Safety checks">
            {gates.map((g) => (
              <li key={g.label} className={g.ok ? styles.gateOk : styles.gateBad}>
                <span aria-hidden>{g.ok ? "✓" : "✕"}</span> {g.label}
                {!g.ok && g.detail ? <span className={styles.gateDetail}>: {g.detail}</span> : null}
              </li>
            ))}
          </ul>

          {lines.length > 0 && (
            <figure className={styles.diff} aria-label="Change preview">
              <figcaption className={styles.diffCaption}>
                <span>Live object against dry-run result</span>
                <span>
                  <span className={styles.statAdd}>+{stats.added}</span>{" "}
                  <span className={styles.statDel}>−{stats.removed}</span>
                </span>
              </figcaption>
              <pre className={styles.diffBody} data-testid="ops-diff">
                {lines
                  .filter((l) => l.type !== "file")
                  .map((l, i) => (
                    <div key={i} className={styles[`d_${l.type}`]}>
                      <span className={styles.gutter}>
                        {l.type === "add" ? "+" : l.type === "del" ? "−" : " "}
                      </span>
                      {l.text}
                    </div>
                  ))}
              </pre>
            </figure>
          )}
        </>
      )}

      <div className={styles.actions}>
        {p.status === "proposed" && (
          <>
            <button className={styles.primary} onClick={onApprove} disabled={!canApprove(p) || !!busy}>
              {busy === "apply" ? "Applying…" : approveLabel(p)}
            </button>
            <button className={styles.ghost} onClick={onReject} disabled={!!busy}>
              Reject
            </button>
          </>
        )}
        {p.status === "info" && <span className={styles.small}>No automatic fix. Follow the explanation above.</span>}
        {p.status === "blocked" && !p.rbacDenied && (
          <span className={styles.small}>This fix is blocked and cannot be applied.</span>
        )}
        {p.status === "blocked" && p.rbacDenied && (
          <span className={styles.rbacDenied} data-testid="ops-rbac-denied">
            Not permitted by RBAC. A cluster admin must grant this verb to Licht&apos;s ServiceAccount (and to{" "}
            <code>ops.verbs</code>) before it can be approved or applied automatically.
          </span>
        )}
        {p.status === "failed" && <span className={styles.small}>The dry-run failed, so this fix cannot be applied.</span>}
        {p.status === "applied" && <span className={styles.small}>Applied. Roll it back from the audit log.</span>}
        {p.status === "rejected" && <span className={styles.small}>Rejected.</span>}
      </div>
    </article>
  );
}
