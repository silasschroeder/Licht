"use client";

import { useMemo, useState } from "react";
import type { ResourceData } from "@/types/kubernetes";
import { lintCluster, type LintCheckResult, type LintSeverity } from "@/lib/lint";
import styles from "./LintView.module.css";

interface LintViewProps {
  resourceData: ResourceData;
  /** namespace scope from the app shell; null/"" = all */
  namespace: string | null;
  onOpenDrawer: (kind: string, namespace: string | null, name: string) => void;
}

type SevFilter = "all" | LintSeverity;
const PAGE = 100;

export function LintView({ resourceData, namespace, onOpenDrawer }: LintViewProps) {
  const [sev, setSev] = useState<SevFilter>("all");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [shown, setShown] = useState<Record<string, number>>({});

  // one linear pass; only reruns when the data or the scope changes
  const report = useMemo(() => lintCluster(resourceData, namespace || ""), [resourceData, namespace]);

  const warnCount = report.checks.reduce((n, c) => n + (c.severity === "warn" ? c.findings.length : 0), 0);
  const infoCount = report.checks.reduce((n, c) => n + (c.severity === "info" ? c.findings.length : 0), 0);
  const visible = report.checks.filter((c) => sev === "all" || c.severity === sev);
  const tripped = report.checks.filter((c) => c.findings.length > 0).length;
  const tone = report.score >= 90 ? "good" : report.score >= 60 ? "fair" : "poor";

  return (
    <div className={styles.page} data-testid="lint-view">
      <section className={styles.scoreCard} aria-label="Lint score">
        <div className={styles.scoreMain}>
          <div className={`${styles.score} ${styles[`tone_${tone}`]}`} data-testid="lint-score">
            {report.score}
            <span className={styles.pct}>%</span>
          </div>
          <div className={styles.scoreCaption}>
            of {report.scanned} {report.scanned === 1 ? "object has" : "objects have"} no findings
          </div>
        </div>
        <div
          className={styles.meter}
          role="img"
          aria-label={`${report.scanned - report.flagged} clean, ${report.flagged} flagged`}
        >
          <div className={`${styles.meterFill} ${styles[`fill_${tone}`]}`} style={{ width: `${report.score}%` }} />
        </div>
        <dl className={styles.facts}>
          <div>
            <dt>Flagged objects</dt>
            <dd data-testid="lint-flagged">{report.flagged}</dd>
          </div>
          <div>
            <dt>Checks tripped</dt>
            <dd>
              {tripped} of {report.checks.length}
            </dd>
          </div>
          <div>
            <dt>Scope</dt>
            <dd>{namespace || "all namespaces"}</dd>
          </div>
        </dl>
      </section>

      <div className={styles.toolbar} role="group" aria-label="Filter by severity">
        <SevButton id="all" label="All" count={warnCount + infoCount} sev={sev} onPick={setSev} />
        <SevButton id="warn" label="Warnings" count={warnCount} sev={sev} onPick={setSev} />
        <SevButton id="info" label="Info" count={infoCount} sev={sev} onPick={setSev} />
        <span className={styles.note}>Read-only. Pod specs are read from the live watch.</span>
      </div>

      {report.scanned === 0 ? (
        <div className={styles.empty} role="status">
          Nothing to lint yet. Findings appear once the live watch has delivered workloads
          {namespace ? ` in ${namespace}` : ""}.
        </div>
      ) : (
        <ul className={styles.checks}>
          {visible.map((c) => (
            <CheckRow
              key={c.id}
              check={c}
              expanded={!!open[c.id]}
              limit={shown[c.id] ?? PAGE}
              onToggle={() => setOpen((o) => ({ ...o, [c.id]: !o[c.id] }))}
              onMore={() => setShown((s) => ({ ...s, [c.id]: (s[c.id] ?? PAGE) + 500 }))}
              onOpenDrawer={onOpenDrawer}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function SevButton({
  id,
  label,
  count,
  sev,
  onPick,
}: {
  id: SevFilter;
  label: string;
  count: number;
  sev: SevFilter;
  onPick: (s: SevFilter) => void;
}) {
  return (
    <button
      type="button"
      className={styles.sevBtn}
      aria-pressed={sev === id}
      data-testid={`lint-filter-${id}`}
      onClick={() => onPick(id)}
    >
      {label} <span className={styles.sevCount}>{count}</span>
    </button>
  );
}

function CheckRow({
  check,
  expanded,
  limit,
  onToggle,
  onMore,
  onOpenDrawer,
}: {
  check: LintCheckResult;
  expanded: boolean;
  limit: number;
  onToggle: () => void;
  onMore: () => void;
  onOpenDrawer: LintViewProps["onOpenDrawer"];
}) {
  const n = check.findings.length;
  const panelId = `lint-panel-${check.id}`;
  return (
    <li className={styles.check} data-testid={`lint-check-${check.id}`} data-count={n}>
      <button
        type="button"
        className={styles.checkHead}
        aria-expanded={expanded}
        aria-controls={panelId}
        disabled={n === 0}
        onClick={onToggle}
      >
        <span className={`${styles.sevMark} ${styles[`sev_${check.severity}`]}`} aria-label={check.severity === "warn" ? "Warning" : "Info"} />
        <span className={styles.checkTitle}>{check.title}</span>
        <span className={styles.checkCount}>{n === 0 ? "clean" : n}</span>
        <span className={styles.chevron} aria-hidden>
          {n === 0 ? "" : expanded ? "−" : "+"}
        </span>
      </button>
      {expanded && n > 0 && (
        <div id={panelId} className={styles.panel}>
          <p className={styles.hint}>{check.hint}</p>
          <ul className={styles.findings}>
            {check.findings.slice(0, limit).map((f, i) => (
              <li key={`${f.kind}/${f.namespace}/${f.name}/${i}`}>
                <button
                  type="button"
                  className={styles.finding}
                  aria-label={`Open ${f.kind} ${f.namespace ? f.namespace + "/" : ""}${f.name}`}
                  onClick={() => onOpenDrawer(f.kind, f.namespace, f.name)}
                >
                  <span className={styles.findName}>{f.namespace ? `${f.namespace}/${f.name}` : f.name}</span>
                  <span className={styles.findKind}>{f.kind}</span>
                  <span className={styles.findDetail}>{f.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          {n > limit && (
            <button type="button" className={styles.more} onClick={onMore}>
              Show more ({n - limit} hidden)
            </button>
          )}
        </div>
      )}
    </li>
  );
}
