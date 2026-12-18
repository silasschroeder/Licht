"use client";

import { useEffect, useState } from "react";
import type { ResourceType } from "@/types/kubernetes";
import { LIST_ENDPOINT, rowKey } from "@/lib/resourceEndpoints";

export interface SelectorMatches {
  /** namespace/name of every object the server says matches; null = no filter active */
  keys: Set<string> | null;
  loading: boolean;
  error: string | null;
}

/**
 * Asks the server which objects match a (client-validated) label selector.
 * Summaries carry no labels, so the selector is applied by the API server via
 * ?labelSelector= and the rows are intersected by namespace/name. `version`
 * (e.g. the live row count) re-runs the query when the watch stream adds or
 * removes objects.
 */
export function useSelectorMatches(
  type: ResourceType,
  selector: string,
  version: number,
  delayMs = 300
): SelectorMatches {
  const [state, setState] = useState<SelectorMatches>({ keys: null, loading: false, error: null });

  useEffect(() => {
    if (selector === "") {
      setState({ keys: null, loading: false, error: null });
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const res = await fetch(
          `${LIST_ENDPOINT[type]}?${new URLSearchParams({ labelSelector: selector })}`,
          { signal: ctl.signal }
        );
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            msg = body.error || body.message || msg;
          } catch {
            /* keep status text */
          }
          setState({ keys: null, loading: false, error: msg });
          return;
        }
        const rows: { namespace?: string; name?: string }[] = (await res.json()) || [];
        setState({ keys: new Set(rows.map(rowKey)), loading: false, error: null });
      } catch (e) {
        if ((e as Error).name !== "AbortError") {
          setState({ keys: null, loading: false, error: "request failed" });
        }
      }
    }, delayMs);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [type, selector, version, delayMs]);

  return state;
}
