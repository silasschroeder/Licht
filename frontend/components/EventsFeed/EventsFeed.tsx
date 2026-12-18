"use client";

import { useState } from "react";
import tableStyles from "@/app/page.module.css";
import { useClusterEvents } from "@/hooks/useClusterEvents";
import styles from "./EventsFeed.module.css";

// Kinds the resource drawer can open; events about anything else show plain text.
const OPENABLE = new Set([
  "Pod", "Service", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob",
  "PersistentVolumeClaim", "PersistentVolume", "Ingress", "HorizontalPodAutoscaler", "ConfigMap",
  "Secret", "ServiceAccount", "Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding", "Node",
]);

type TypeFilter = "" | "Warning" | "Normal";
const FILTERS: { value: TypeFilter; label: string }[] = [
  { value: "", label: "All" },
  { value: "Warning", label: "Warning" },
  { value: "Normal", label: "Normal" },
];

interface Props {
  namespace: string | null;
  onOpen: (kind: string, namespace: string | null, name: string) => void;
}

/** Newest-first events from every namespace (or the scoped one). */
export function EventsFeed({ namespace, onOpen }: Props) {
  const [type, setType] = useState<TypeFilter>("");
  const { events, error } = useClusterEvents(type, namespace);

  return (
    <div>
      <div className={styles.filters} role="group" aria-label="Event type">
        {FILTERS.map((f) => (
          <button
            key={f.value || "all"}
            className={`${styles.chip} ${type === f.value ? styles.chipOn : ""}`}
            aria-pressed={type === f.value}
            onClick={() => setType(f.value)}
            data-testid={`events-filter-${f.label.toLowerCase()}`}
          >
            {f.label}
          </button>
        ))}
        {events && (
          <span className={styles.total} data-testid="events-total">
            {events.length} {events.length === 1 ? "event" : "events"}
          </span>
        )}
      </div>

      {error && !events && (
        <div className={styles.error} role="alert">
          Could not load events: {error}
        </div>
      )}
      {!events && !error && <div className={styles.state}>Loading events...</div>}
      {events && events.length === 0 && (
        <div className={styles.state}>
          {type ? `No ${type} events` : "No events"}
          {namespace ? ` in namespace "${namespace}"` : " in the cluster"}.
        </div>
      )}
      {events && events.length > 0 && (
        <div className={tableStyles.tableRegion}>
          <div className={tableStyles.tableWrapper}>
            <div className={tableStyles.tableInner}>
              <table className={tableStyles.table} role="table" aria-label="Cluster events table" data-testid="events-table">
                <thead>
                  <tr>
                    <th scope="col">Last seen</th>
                    <th scope="col">Type</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Object</th>
                    <th scope="col">Message</th>
                    <th scope="col">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e, i) => (
                    <tr key={`${e.time}/${e.namespace}/${e.object}/${e.reason}/${i}`}>
                      <td title={e.lastSeen}>{e.age}</td>
                      <td>
                        <span className={`${styles.badge} ${e.type === "Warning" ? styles.warn : styles.ok}`}>
                          <span className={styles.dot} />
                          {e.type}
                        </span>
                      </td>
                      <td>{e.reason}</td>
                      <td>
                        {OPENABLE.has(e.kind) ? (
                          <button
                            className={styles.objLink}
                            onClick={() => onOpen(e.kind, e.namespace || null, e.object)}
                            aria-label={`Open ${e.kind} ${e.object}`}
                          >
                            {e.kind}/{e.object}
                          </button>
                        ) : (
                          <span className={styles.objPlain}>
                            {e.kind}/{e.object}
                          </span>
                        )}
                        {e.namespace && <span className={styles.ns}>{e.namespace}</span>}
                      </td>
                      <td className={styles.msg}>{e.message}</td>
                      <td>{e.count > 1 ? e.count : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
