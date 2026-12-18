"use client";
// Which overview the Home rail entry shows: the cluster map (default) or the classic Home dashboard.
// Persisted to localStorage like the theme (hooks/useTheme.ts).
import { useCallback, useEffect, useState } from "react";

export type OverviewMode = "map" | "classic";
const KEY = "licht-overview";

export function useOverviewMode(): [OverviewMode, (m: OverviewMode) => void] {
  const [mode, setModeState] = useState<OverviewMode>("map");
  useEffect(() => {
    if (localStorage.getItem(KEY) === "classic") setModeState("classic");
  }, []);
  const setMode = useCallback((m: OverviewMode) => {
    setModeState(m);
    localStorage.setItem(KEY, m);
  }, []);
  return [mode, setMode];
}
