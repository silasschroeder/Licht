"use client";

import { AppShell } from "../components/AppShell";
import { useDashboardState } from "./dashboard/useDashboardState";
import { ViewRouter } from "./dashboard/ViewRouter";
import { Overlays } from "./dashboard/Overlays";

export default function Dashboard() {
  const s = useDashboardState();

  return (
    <AppShell
      activeView={s.activeView}
      counts={s.counts}
      crds={s.crds}
      onViewSelect={s.setActiveView}
      railCollapsed={s.railCollapsed}
      onToggleRail={() => s.setRailCollapsed((c) => !c)}
      namespaces={(s.namespaces || []).map((n) => n.name)}
      selectedNamespace={s.selectedNamespace}
      onNamespaceChange={s.setSelectedNamespace}
      connectionState={s.connectionState}
      lastUpdated={s.lastUpdated}
      onSearchClick={() => s.setQuickFilterOpen(true)}
      onCreateClick={() => s.setCreateOpen(true)}
      onAIClick={() => s.openAI(null, null)}
      theme={s.theme}
      onToggleTheme={s.toggleTheme}
    >
      <ViewRouter s={s} />
      <Overlays s={s} />
    </AppShell>
  );
}
