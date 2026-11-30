"use client";

import { useEffect, useState } from "react";
import styles from "./EventsView.module.css";

interface EventInfo {
  type: string;
  reason: string;
  message: string;
  count: number;
  age: string;
  lastSeen: string;
}

interface EventsViewProps {
  kind: string;
  name: string;
  namespace: string | null;
}

export function EventsView({ kind, name, namespace }: EventsViewProps) {
  const [events, setEvents] = useState<EventInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ kind, name });
    if (namespace) params.set("namespace", namespace);
    fetch(`/api/events?${params}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load events: ${res.status}`);
        return res.json();
      })
      .then((data: EventInfo[]) => {
        if (!cancelled) setEvents(data || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, name, namespace]);

  if (loading) return <div className={styles.state}>Loading…</div>;
  if (error) return <div className={styles.error}>{error}</div>;
  if (events.length === 0)
    return <div className={styles.state}>No events for this resource.</div>;

  return (
    <div className={styles.list}>
      {events.map((e, i) => (
        <div key={i} className={styles.event}>
          <div className={styles.row}>
            <span
              className={`${styles.type} ${
                e.type === "Warning" ? styles.warning : styles.normal
              }`}
            >
              {e.type}
            </span>
            <span className={styles.reason}>{e.reason}</span>
            <span className={styles.age}>
              {e.count > 1 ? `${e.count}× · ` : ""}
              {e.age}
            </span>
          </div>
          <div className={styles.message}>{e.message}</div>
        </div>
      ))}
    </div>
  );
}
