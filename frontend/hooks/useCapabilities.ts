"use client";

import { useEffect, useState } from "react";

export interface Capabilities {
  readOnly: boolean;
  ai: boolean;
  aiModel: string;
  metrics: boolean;
}

// Until the server answers we assume writes are allowed: the server enforces
// read-only mode with 403s regardless, the UI only mirrors it.
const DEFAULTS: Capabilities = { readOnly: false, ai: false, aiModel: "", metrics: false };

let cached: Capabilities | null = null;
let inflight: Promise<Capabilities> | null = null;

export function loadCapabilities(): Promise<Capabilities> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = fetch("/api/capabilities")
      .then((r) => (r.ok ? r.json() : DEFAULTS))
      .then((d) => (cached = { ...DEFAULTS, ...d }))
      .catch(() => DEFAULTS)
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
  const [caps, setCaps] = useState<Capabilities>(cached ?? DEFAULTS);
  useEffect(() => {
    let live = true;
    loadCapabilities().then((c) => live && setCaps(c));
    return () => {
      live = false;
    };
  }, []);
  return caps;
}
