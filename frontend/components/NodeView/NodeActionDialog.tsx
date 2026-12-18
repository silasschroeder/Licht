"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./NodeView.module.css";

export interface DrainPod {
  namespace: string;
  name: string;
  status: string;
  message?: string;
}
export interface DrainPlan {
  node: string;
  dryRun: boolean;
  cordoned: boolean;
  evict: DrainPod[];
  skipped: DrainPod[];
  warnings: string[];
  blocked: number;
}

export type NodeAction = "cordon" | "uncordon" | "drain";

async function post<T>(path: string, body: object): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
  return data as T;
}

interface Props {
  action: NodeAction;
  node: string;
  onClose: () => void;
}

/** Confirm dialog for cordon / uncordon / drain. Drain shows the server-side dry-run plan first. */
export function NodeActionDialog({ action, node, onClose }: Props) {
  const [plan, setPlan] = useState<DrainPlan | null>(null);
  const [result, setResult] = useState<DrainPlan | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(action === "drain");
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Drain: ask the server for a dry-run plan before offering the confirm button.
  useEffect(() => {
    if (action !== "drain") return;
    let live = true;
    post<DrainPlan>("/api/nodes/drain", { name: node, dryRun: true })
      .then((p) => live && setPlan(p))
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [action, node]);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      if (action === "drain") {
        const r = await post<DrainPlan>("/api/nodes/drain", { name: node, dryRun: false });
        setResult(r);
      } else {
        await post("/api/nodes/cordon", { name: node, cordon: action === "cordon" });
        setDone(action === "cordon" ? "Cordoned" : "Uncordoned");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const finished = result !== null || done !== null;
  const nEvict = plan?.evict.length ?? 0;
  const title =
    action === "drain" ? `Drain ${node}` : action === "cordon" ? `Cordon ${node}` : `Uncordon ${node}`;
  const confirmLabel =
    action === "drain"
      ? nEvict > 0
        ? `Cordon and evict ${nEvict} ${nEvict === 1 ? "pod" : "pods"}`
        : "Cordon node"
      : action === "cordon"
      ? "Cordon node"
      : "Uncordon node";

  return (
    <div className={styles.overlay} onClick={onClose} data-testid="node-dialog-overlay">
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="node-dialog-title"
        onClick={(e) => e.stopPropagation()}
        data-testid="node-dialog"
      >
        <h2 id="node-dialog-title" className={styles.dialogTitle}>
          {title}
        </h2>

        {!finished && action === "cordon" && (
          <p className={styles.text}>
            New pods will not be scheduled on this node. Pods already running keep running.
          </p>
        )}
        {!finished && action === "uncordon" && (
          <p className={styles.text}>This node will accept new pods again.</p>
        )}

        {action === "drain" && !finished && (
          <>
            {busy && !plan && <p className={styles.text}>Checking what would be evicted...</p>}
            {plan && (
              <>
                <p className={styles.text}>
                  The node is cordoned, then pods are evicted through the Eviction API, so
                  PodDisruptionBudgets are respected. Nothing has changed yet.
                </p>
                <PodList title="Will be evicted" pods={plan.evict} testid="drain-evict" />
                {plan.blocked > 0 && (
                  <p className={styles.warn} role="status">
                    {plan.blocked} {plan.blocked === 1 ? "eviction is" : "evictions are"} blocked by a
                    PodDisruptionBudget right now and will be left running.
                  </p>
                )}
                {plan.warnings.map((w) => (
                  <p key={w} className={styles.warn}>
                    {w}
                  </p>
                ))}
                <PodList title="Left alone" pods={plan.skipped} testid="drain-skipped" collapsed />
              </>
            )}
          </>
        )}

        {result && (
          <div role="status" data-testid="drain-result">
            <p className={styles.text}>
              Node cordoned. {result.evict.filter((p) => p.status === "evicted").length} evicted
              {result.blocked > 0 ? `, ${result.blocked} blocked by a PodDisruptionBudget` : ""}.
            </p>
            <PodList
              title="Not evicted"
              pods={result.evict.filter((p) => p.status !== "evicted")}
              testid="drain-failed"
            />
          </div>
        )}
        {done && (
          <p className={styles.text} role="status" data-testid="node-action-done">
            {done} {node}.
          </p>
        )}

        {error && (
          <p className={styles.error} role="alert" data-testid="node-dialog-error">
            {error}
          </p>
        )}

        <div className={styles.dialogActions}>
          <button ref={cancelRef} className={styles.btn} onClick={onClose}>
            {finished ? "Close" : "Cancel"}
          </button>
          {!finished && (
            <button
              className={`${styles.btn} ${action === "uncordon" ? styles.btnPrimary : styles.btnDanger}`}
              onClick={confirm}
              disabled={busy || (action === "drain" && !plan)}
              data-testid="node-dialog-confirm"
            >
              {busy && plan ? "Working..." : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function PodList({
  title,
  pods,
  testid,
  collapsed,
}: {
  title: string;
  pods: DrainPod[];
  testid: string;
  collapsed?: boolean;
}) {
  if (pods.length === 0) return null;
  return (
    <details className={styles.podList} open={!collapsed} data-testid={testid}>
      <summary>
        {title} ({pods.length})
      </summary>
      <ul>
        {pods.map((p) => (
          <li key={`${p.namespace}/${p.name}`}>
            <span className={styles.mono}>
              {p.namespace}/{p.name}
            </span>
            {p.message && <span className={styles.reason}>{p.message}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
