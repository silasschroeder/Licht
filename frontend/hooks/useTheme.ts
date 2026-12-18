"use client";

import { useEffect, useState } from "react";

type Theme = "light" | "dark";

// Light is the default. Persisted to localStorage; sets data-theme on <html>.
export function useTheme() {
  const [theme, setTheme] = useState<Theme>("light");
  // Every mounted instance (the shell, and the cluster map after a "Group by" switch) starts as "light".
  // Do not write that default back before the saved theme is read, or a remount flashes light and can persist it.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("licht-theme") as Theme | null;
    if (saved === "dark" || saved === "light") setTheme(saved);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("licht-theme", theme);
  }, [theme, loaded]);

  return {
    theme,
    toggle: () => setTheme((t) => (t === "light" ? "dark" : "light")),
  };
}
