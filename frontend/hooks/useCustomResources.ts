"use client";

import { useEffect, useState } from "react";
import type {
  CRDInfo,
  CustomResourceList,
  HelmRelease,
} from "@/types/kubernetes";

interface Polled<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

// Fetch JSON now and then every intervalMs; stale data stays visible while a
// refresh is in flight so tables do not flash. Pass url=null to stay idle.
function usePolledJSON<T>(url: string | null, intervalMs: number): Polled<T> {
  const [state, setState] = useState<Polled<T>>({
    data: null,
    loading: !!url,
    error: null,
  });

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setState({ data: null, loading: true, error: null });

    const load = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || `Request failed: ${res.status}`);
        }
        const json = (await res.json()) as T;
        if (!cancelled) setState({ data: json, loading: false, error: null });
      } catch (err) {
        if (!cancelled)
          setState((s) => ({
            data: s.data,
            loading: false,
            error: err instanceof Error ? err.message : "Request failed",
          }));
      }
    };

    load();
    const id = setInterval(load, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [url, intervalMs]);

  return state;
}

/** CRD discovery for the rail. Refreshed every minute; failures yield []. */
export function useCrds(): CRDInfo[] {
  const { data } = usePolledJSON<CRDInfo[]>("/api/crds", 60_000);
  return data ?? [];
}

/** Instances of one custom resource type, optionally namespace-scoped. */
export function useCustomResources(crd: CRDInfo | null, namespace: string | null) {
  const url = crd
    ? `/api/custom/${encodeURIComponent(crd.group)}/${encodeURIComponent(
        crd.version
      )}/${encodeURIComponent(crd.plural)}${
        namespace && crd.scope === "Namespaced"
          ? `?namespace=${encodeURIComponent(namespace)}`
          : ""
      }`
    : null;
  return usePolledJSON<CustomResourceList>(url, 10_000);
}

/** Helm releases, only fetched while `enabled` (the Helm view is open). */
export function useHelmReleases(enabled: boolean, namespace: string | null) {
  const url = enabled
    ? `/api/helm/releases${
        namespace ? `?namespace=${encodeURIComponent(namespace)}` : ""
      }`
    : null;
  return usePolledJSON<HelmRelease[]>(url, 15_000);
}
