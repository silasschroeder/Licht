"use client";

import { useEffect, useState } from "react";

export interface ClusterEvent {
  type: string;
  reason: string;
  message: string;
  count: number;
  age: string;
  lastSeen: string;
  namespace: string;
  kind: string;
  object: string;
  time: string;
}

/** Polls the cluster-wide events feed (events are not on the watch stream). */
export function useClusterEvents(type: "" | "Warning" | "Normal", namespace: string | null, pollMs = 10_000) {
  const [events, setEvents] = useState<ClusterEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ctl = new AbortController();
    const load = async () => {
      const p = new URLSearchParams({ limit: "500" });
      if (type) p.set("type", type);
      if (namespace) p.set("namespace", namespace);
      try {
        const res = await fetch(`/api/events/all?${p}`, { signal: ctl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: ClusterEvent[] = (await res.json()) || [];
        if (!cancelled) {
          setEvents(data);
          setError(null);
        }
      } catch (e) {
        if (!cancelled && (e as Error).name !== "AbortError") setError((e as Error).message);
      }
    };
    setEvents(null);
    load();
    const id = setInterval(load, pollMs);
    return () => {
      cancelled = true;
      ctl.abort();
      clearInterval(id);
    };
  }, [type, namespace, pollMs]);

  return { events, error };
}
