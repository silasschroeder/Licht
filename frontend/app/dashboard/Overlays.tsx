"use client";

import { QuickFilter } from "../../components/QuickFilter";
import { ResourceDrawer } from "../../components/ResourceDrawer";
import { CreateResource } from "../../components/CreateResource";
import { AIAssistant } from "../../components/AIAssistant";
import type { DashboardState } from "./useDashboardState";

export function Overlays({ s }: { s: DashboardState }) {
  const { drawerTarget } = s;
  return (
    <>
      <ResourceDrawer
        isOpen={s.yamlOpen}
        onClose={() => s.setYamlOpen(false)}
        kind={drawerTarget?.kind || ""}
        name={drawerTarget?.name || ""}
        namespace={drawerTarget?.namespace || null}
        resourceData={s.resourceData}
        formatAge={s.formatAge}
        custom={drawerTarget?.custom}
        onExplain={
          drawerTarget?.custom
            ? undefined
            : (kind, namespace, name) => {
                s.setYamlOpen(false);
                s.openAI(
                  { kind, namespace, name },
                  `Explain the current state of this ${kind} and flag any problems.`
                );
              }
        }
      />

      <CreateResource
        isOpen={s.createOpen}
        onClose={() => s.setCreateOpen(false)}
        namespaces={(s.namespaces || []).map((n) => n.name)}
        selectedNamespace={s.selectedNamespace}
        onCreated={() => {}}
      />

      <AIAssistant
        isOpen={s.aiOpen}
        onClose={() => s.setAiOpen(false)}
        context={s.aiContext}
        seedPrompt={s.aiSeed}
      />

      <QuickFilter
        isOpen={s.quickFilterOpen}
        onClose={() => s.setQuickFilterOpen(false)}
        resourceData={s.resourceData}
        onSelectResource={s.handleQuickFilterSelect}
        onFilterChange={() => {}}
      />
    </>
  );
}
