"use client";

import { ReactNode } from "react";
import styles from "./AppShell.module.css";
import ResourceRail, { RailView } from "./ResourceRail";
import TopBar from "./TopBar";
import type { CRDInfo } from "@/types/kubernetes";

interface AppShellProps {
  activeView: RailView;
  counts: Record<string, number>;
  crds?: CRDInfo[];
  onViewSelect: (view: RailView) => void;
  railCollapsed: boolean;
  onToggleRail: () => void;
  namespaces: string[];
  selectedNamespace: string | null;
  onNamespaceChange: (ns: string | null) => void;
  connectionState: "connecting" | "live" | "reconnecting";
  lastUpdated: Date | null;
  onSearchClick: () => void;
  onCreateClick: () => void;
  onAIClick: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  children: ReactNode;
}

export default function AppShell({
  activeView,
  counts,
  crds,
  onViewSelect,
  railCollapsed,
  onToggleRail,
  namespaces,
  selectedNamespace,
  onNamespaceChange,
  connectionState,
  lastUpdated,
  onSearchClick,
  onCreateClick,
  onAIClick,
  theme,
  onToggleTheme,
  children,
}: AppShellProps) {
  return (
    <div className={styles.shell}>
      <ResourceRail
        active={activeView}
        counts={counts}
        crds={crds}
        onSelect={onViewSelect}
        collapsed={railCollapsed}
        onToggleCollapsed={onToggleRail}
      />
      <TopBar
        namespaces={namespaces}
        selectedNamespace={selectedNamespace}
        onNamespaceChange={onNamespaceChange}
        connectionState={connectionState}
        lastUpdated={lastUpdated}
        onSearchClick={onSearchClick}
        onCreateClick={onCreateClick}
        onAIClick={onAIClick}
        theme={theme}
        onToggleTheme={onToggleTheme}
      />
      <main className={styles.center}>{children}</main>
    </div>
  );
}
