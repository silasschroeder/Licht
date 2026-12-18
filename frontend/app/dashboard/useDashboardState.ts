"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useKubernetesData } from "../../hooks/useKubernetesData";
import { useTheme } from "../../hooks/useTheme";
import { useCrds } from "../../hooks/useCustomResources";
import type { RailView } from "../../components/AppShell";
import type { CRDInfo, CustomRef, Pod, ResourceType } from "@/types/kubernetes";

export type ObjectRef = {
  kind: string;
  namespace: string | null;
  name: string;
  /** Set for custom resources: read-only, YAML served by /api/custom. */
  custom?: CustomRef;
};

export function useDashboardState() {
  const [activeView, setActiveView] = useState<RailView>("home");
  const [selectedNamespace, setSelectedNamespace] = useState<string | null>(
    null
  );
  const [yamlOpen, setYamlOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiContext, setAiContext] = useState<ObjectRef | null>(null);
  const [aiSeed, setAiSeed] = useState<string | null>(null);
  const [drawerTarget, setDrawerTarget] = useState<ObjectRef | null>(null);
  const [highlightPodKey, setHighlightPodKey] = useState<string | null>(null);
  const [quickFilterOpen, setQuickFilterOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const highlightTimerRef = useRef<NodeJS.Timeout | null>(null);

  const { theme, toggle: toggleTheme } = useTheme();

  // Age timer
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Format age from ISO time
  function formatAge(iso: string | null | undefined): string {
    if (!iso) return "-";
    const ts = new Date(iso).getTime();
    if (!Number.isFinite(ts)) return "-";
    let s = Math.max(0, Math.floor((now - ts) / 1000));
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  const data = useKubernetesData();
  const crds = useCrds();

  const openDrawer = useCallback(
    (kind: string, namespace: string | null, name: string) => {
      setDrawerTarget({ kind, namespace, name });
      setYamlOpen(true);
    },
    []
  );

  const openCustomDrawer = useCallback(
    (crd: CRDInfo, namespace: string | null, name: string) => {
      setDrawerTarget({
        kind: crd.kind,
        namespace,
        name,
        custom: { group: crd.group, version: crd.version, plural: crd.plural },
      });
      setYamlOpen(true);
    },
    []
  );

  const openAI = useCallback(
    (context: ObjectRef | null, seed: string | null) => {
      setAiContext(context);
      setAiSeed(seed);
      setAiOpen(true);
    },
    []
  );

  // Handle pod selection from NamespaceCanvas
  const handlePodSelect = useCallback((pod: Pod) => {
    setActiveView("pods");
    setSelectedNamespace(pod.namespace);

    const key = `${pod.namespace}/${pod.name}`;
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightPodKey(key);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightPodKey(null);
      highlightTimerRef.current = null;
    }, 2000);

    setTimeout(() => {
      const rowEl = document.querySelector(
        `[data-pod-row="${pod.namespace}/${pod.name}"]`
      );
      if (rowEl) {
        rowEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 140);
  }, []);

  // Keyboard shortcut for quick filter (Cmd+K / Ctrl+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setQuickFilterOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Handle resource selection from QuickFilter
  const handleQuickFilterSelect = useCallback(
    (type: ResourceType, name: string, namespace: string | null) => {
      setActiveView(type);
      if (namespace) setSelectedNamespace(namespace);
    },
    []
  );

  return {
    ...data,
    crds,
    activeView,
    setActiveView,
    selectedNamespace,
    setSelectedNamespace,
    yamlOpen,
    setYamlOpen,
    createOpen,
    setCreateOpen,
    aiOpen,
    setAiOpen,
    aiContext,
    aiSeed,
    drawerTarget,
    highlightPodKey,
    quickFilterOpen,
    setQuickFilterOpen,
    railCollapsed,
    setRailCollapsed,
    theme,
    toggleTheme,
    now,
    formatAge,
    openDrawer,
    openCustomDrawer,
    openAI,
    handlePodSelect,
    handleQuickFilterSelect,
  };
}

export type DashboardState = ReturnType<typeof useDashboardState>;
