"use client";

import { useEffect, useState } from "react";

export interface Capabilities {
  readOnly: boolean;
  ai: boolean;
  aiModel: string;
  metrics: boolean;
  /** false until the server has answered; writes stay hidden while unknown. */
  known: boolean;
}

// Until the server answers (or when it cannot be reached) the capabilities are
// UNKNOWN: write controls are hidden (readOnly: true) so a failed response is
// never mistaken for "writes allowed". The server enforces read-only with 403s
// regardless; the UI only mirrors it. Failures are never cached and are retried.
const UNKNOWN: Capabilities = { readOnly: true, ai: false, aiModel: "", metrics: false, known: false };
const RETRY_MS = 3000;

let cached: Capabilities | null = null;
let inflight: Promise<Capabilities> | null = null;

export function loadCapabilities(): Promise<Capabilities> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = fetch("/api/capabilities")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || typeof d !== "object") return UNKNOWN;
        return (cached = { ...UNKNOWN, ...d, known: true });
      })
      .catch(() => UNKNOWN)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Test hook: forget the cached response. */
export function resetCapabilitiesCache() {
  cached = null;
  inflight = null;
}

export function useCapabilities(): Capabilities {
  const [caps, setCaps] = useState<Capabilities>(cached ?? UNKNOWN);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () =>
      loadCapabilities().then((c) => {
        if (!live) return;
        setCaps(c);
        if (!c.known) timer = setTimeout(attempt, RETRY_MS);
      });
    attempt();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return caps;
}
