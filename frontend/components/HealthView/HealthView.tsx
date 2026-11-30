"use client";

import { useEffect, useState } from "react";
import { ResourceData, Node } from "@/types/kubernetes";
import { deriveProblems, Problem } from "@/lib/health";
import styles from "./HealthView.module.css";

interface PodUsage {
  cpu: string;
  memory: string;
}
interface PodMetricsResponse {
  available: boolean;
  items: Record<string, PodUsage>;
}
interface NodeHealthInfo {
  name: string;
  ready: boolean;
  cpuUsedMilli: number;
  cpuAllocMilli: number;
  memUsedBytes: number;
  memAllocBytes: number;
}
interface NodeHealthResponse {
  metricsAvailable: boolean;
  nodes: NodeHealthInfo[];
}

interface HealthViewProps {
  resourceData: ResourceData;
  nodes: Node[];
  onOpenDrawer: (kind: string, namespace: string | null, name: string) => void;
  onExplain?: (
    context: { kind: string; namespace: string | null; name: string },
    seed: string
  ) => void;
}

// topBy ranks pod metrics by a parsed quantity (cpu "123m", memory "45Mi").
// Exported for unit testing.
export function topBy(
  items: Record<string, PodUsage>,
  key: "cpu" | "memory",
  n: number
): { name: string; value: string; sort: number }[] {
  return Object.entries(items)
    .map(([name, u]) => ({ name, value: u[key], sort: parseQuantity(u[key]) }))
    .sort((a, b) => b.sort - a.sort)
    .slice(0, n);
}

// parseQuantity turns "123m"/"45Mi"/"2Gi" into a comparable number. Only needs
// to be monotonic for sorting, not exact.
function parseQuantity(q: string): number {
  if (!q) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/.exec(q.trim());
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const unit = m[2];
  const mult: Record<string, number> = {
    "": 1, m: 0.001, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4,
    k: 1e3, M: 1e6, G: 1e9,
  };
  return n * (mult[unit] ?? 1);
}

function fmtBytes(b: number): string {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + "Gi";
  if (b >= 1024 ** 2) return Math.round(b / 1024 ** 2) + "Mi";
  return Math.round(b / 1024) + "Ki";
}

export function HealthView({
  resourceData,
  nodes,
  onOpenDrawer,
  onExplain,
}: HealthViewProps) {
  const [podMetrics, setPodMetrics] = useState<PodMetricsResponse | null>(null);
  const [nodeHealth, setNodeHealth] = useState<NodeHealthResponse | null>(null);

  useEffect(() => {
    fetch("/api/metrics/pods?namespace=")
      .then((r) => r.json())
      .then(setPodMetrics)
      .catch(() => setPodMetrics({ available: false, items: {} }));
    fetch("/api/health/nodes")
      .then((r) => r.json())
      .then(setNodeHealth)
      .catch(() => setNodeHealth({ metricsAvailable: false, nodes: [] }));
  }, []);

  const problems = deriveProblems(resourceData, nodes);
  const critical = problems.filter((p) => p.sev === "critical");
  const warnings = problems.filter((p) => p.sev === "warn");

  const pods = resourceData.pods || [];
  const runningPods = pods.filter((p) => p.status === "Running").length;
  const nodesReady = (nodeHealth?.nodes || nodes).filter((n) =>
    "ready" in n ? (n as NodeHealthInfo).ready : (n as Node).status === "Ready"
  ).length;
  const nodeTotal = nodes.length || nodeHealth?.nodes.length || 0;

  const topCPU = podMetrics?.available ? topBy(podMetrics.items, "cpu", 10) : [];
  const topMem = podMetrics?.available
    ? topBy(podMetrics.items, "memory", 10)
    : [];

  return (
    <div className={styles.page}>
      {/* Summary tiles */}
      <div className={styles.tiles}>
        <Tile label="Pods running" value={`${runningPods}/${pods.length}`} />
        <Tile label="Problems" value={problems.length} tone={problems.length ? "warn" : "ok"} />
        <Tile label="Critical" value={critical.length} tone={critical.length ? "crit" : "ok"} />
        <Tile label="Nodes ready" value={`${nodesReady}/${nodeTotal}`} tone={nodesReady < nodeTotal ? "warn" : "ok"} />
      </div>

      {/* Problems */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Problems</h3>
        {problems.length === 0 ? (
          <div className={styles.allClear}>All clear — no problems detected.</div>
        ) : (
          <ul className={styles.problemList}>
            {[...critical, ...warnings].map((p, i) => (
              <ProblemRow key={`${p.kind}/${p.namespace}/${p.name}/${i}`} p={p} onOpenDrawer={onOpenDrawer} onExplain={onExplain} />
            ))}
          </ul>
        )}
      </section>

      {/* Node capacity */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Node capacity</h3>
        {nodeHealth && !nodeHealth.metricsAvailable && (
          <div className={styles.hint}>
            Node usage needs metrics-server. Showing allocatable only.
          </div>
        )}
        <div className={styles.nodeList}>
          {(nodeHealth?.nodes || []).map((n) => (
            <div key={n.name} className={styles.nodeRow}>
              <div className={styles.nodeName}>
                <span className={`${styles.dot} ${n.ready ? styles.ok : styles.crit}`} />
                {n.name}
              </div>
              <Bar
                label="CPU"
                used={n.cpuUsedMilli}
                alloc={n.cpuAllocMilli}
                fmt={(v) => `${v}m`}
              />
              <Bar
                label="Mem"
                used={n.memUsedBytes}
                alloc={n.memAllocBytes}
                fmt={fmtBytes}
              />
            </div>
          ))}
        </div>
      </section>

      {/* Top consumers */}
      {podMetrics?.available && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Top consumers</h3>
          <div className={styles.topGrid}>
            <TopTable title="By CPU" rows={topCPU} />
            <TopTable title="By memory" rows={topMem} />
          </div>
        </section>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  tone = "ok",
}: {
  label: string;
  value: string | number;
  tone?: "ok" | "warn" | "crit";
}) {
  return (
    <div className={`${styles.tile} ${styles[`tone_${tone}`]}`}>
      <div className={styles.tileValue}>{value}</div>
      <div className={styles.tileLabel}>{label}</div>
    </div>
  );
}

function Bar({
  label,
  used,
  alloc,
  fmt,
}: {
  label: string;
  used: number;
  alloc: number;
  fmt: (v: number) => string;
}) {
  const pct = alloc > 0 ? Math.min(100, Math.round((used / alloc) * 100)) : 0;
  const hot = pct >= 85;
  return (
    <div className={styles.bar}>
      <span className={styles.barLabel}>{label}</span>
      <div className={styles.barTrack}>
        <div
          className={`${styles.barFill} ${hot ? styles.barHot : ""}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className={styles.barText}>
        {fmt(used)} / {fmt(alloc)} ({pct}%)
      </span>
    </div>
  );
}

function ProblemRow({
  p,
  onOpenDrawer,
  onExplain,
}: {
  p: Problem;
  onOpenDrawer: HealthViewProps["onOpenDrawer"];
  onExplain: HealthViewProps["onExplain"];
}) {
  return (
    <li className={styles.problemRowWrap}>
      <button
        className={styles.problemRow}
        onClick={() => onOpenDrawer(p.kind, p.namespace, p.name)}
      >
        <span className={`${styles.dot} ${p.sev === "critical" ? styles.crit : styles.warn}`} />
        <span className={styles.problemName}>
          {p.namespace ? `${p.namespace}/${p.name}` : p.name}
        </span>
        <span className={styles.problemKind}>{p.kind}</span>
        <span className={styles.problemReason}>
          {p.reason}
          {p.detail ? ` · ${p.detail}` : ""}
        </span>
      </button>
      {onExplain && (
        <button
          className={styles.explainBtn}
          onClick={() =>
            onExplain(
              { kind: p.kind, namespace: p.namespace, name: p.name },
              `This ${p.kind} is flagged: "${p.reason}"${p.detail ? ` (${p.detail})` : ""}. Explain the likely cause and how to fix it.`
            )
          }
        >
          Explain
        </button>
      )}
    </li>
  );
}

function TopTable({
  title,
  rows,
}: {
  title: string;
  rows: { name: string; value: string }[];
}) {
  return (
    <div className={styles.topTable}>
      <div className={styles.topTitle}>{title}</div>
      {rows.length === 0 ? (
        <div className={styles.hint}>No data.</div>
      ) : (
        rows.map((r) => (
          <div key={r.name} className={styles.topRow}>
            <span className={styles.topName}>{r.name}</span>
            <span className={styles.topValue}>{r.value}</span>
          </div>
        ))
      )}
    </div>
  );
}
