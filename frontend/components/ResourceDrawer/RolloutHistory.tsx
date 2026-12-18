"use client";

import { useCapabilities } from "@/hooks/useCapabilities";
import { useCallback, useEffect, useState } from "react";
import styles from "./RolloutHistory.module.css";

interface Revision {
  revision: number;
  name: string;
  images: string[];
  age: string;
  replicas: number;
  current: boolean;
}

interface Props {
  namespace: string;
  name: string;
  onRolledBack: () => void;
}

export function RolloutHistory({ namespace, name, onRolledBack }: Props) {
  const { readOnly } = useCapabilities();
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setRevisions(null);
    const params = new URLSearchParams({ ns: namespace, name });
    fetch(`/api/rollout/history?${params}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `HTTP ${res.status}`);
        return res.json();
      })
      .then((d) => !cancelled && setRevisions(d))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [namespace, name]);

  const rollback = useCallback(
    async (rev: Revision) => {
      if (!window.confirm(`Roll back "${name}" to revision ${rev.revision} (${rev.images.join(", ")})?`)) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/rollback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ns: namespace, name, revision: rev.revision }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `HTTP ${res.status}`);
        onRolledBack();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Rollback failed");
      } finally {
        setBusy(false);
      }
    },
    [namespace, name, onRolledBack]
  );

  return (
    <div className={styles.wrap}>
      <div className={styles.title}>Rollout history</div>
      {error && <div className={styles.error}>{error}</div>}
      {revisions && revisions.length === 0 && <div className={styles.muted}>No revisions.</div>}
      {!revisions && !error && <div className={styles.muted}>Loading...</div>}
      {revisions && revisions.length > 0 && (
        <ul className={styles.list}>
          {revisions.map((r) => (
            <li key={r.revision} className={styles.row}>
              <span className={styles.rev}>#{r.revision}</span>
              <span className={styles.images} title={r.images.join("\n")}>
                {r.images.join(", ")}
              </span>
              <span className={styles.age}>{r.age}</span>
              {r.current ? (
                <span className={styles.current}>current</span>
              ) : readOnly ? null : (
                <button className={styles.btn} disabled={busy} onClick={() => rollback(r)}>
                  Rollback
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
