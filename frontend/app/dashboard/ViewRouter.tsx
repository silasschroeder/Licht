"use client";

import ResourceTable from "../../components/ResourceTable";
import { NamespaceCanvas } from "../../components/NamespaceCanvas";
import { ResourceExplorer } from "../../components/ResourceExplorer";
import { Home } from "../../components/Home";
import { ClusterMap, OverviewSwitch, useOverviewMode } from "../../components/ClusterMap";
import mapStyles from "../../components/ClusterMap/ClusterMap.module.css";
import { HealthView } from "../../components/HealthView";
import { OpsAgent } from "../../components/OpsAgent";
import type { ResourceType } from "@/types/kubernetes";
import styles from "../page.module.css";
import { CustomResourceView } from "../../components/CustomResources";
import { NodeList } from "../../components/NodeView";
import { EventsFeed } from "../../components/EventsFeed";
import { HelmReleases } from "../../components/HelmReleases";
import { RESOURCE_KINDS, viewTitle, crdForView } from "./viewConfig";
import { LabelFilter } from "../../components/LabelFilter/LabelFilter";
import { useSelectorMatches } from "../../hooks/useSelectorMatches";
import { parseLabelSelector } from "@/lib/labelSelector";
import { rowKey } from "@/lib/resourceEndpoints";
import { useState } from "react";
import type { DashboardState } from "./useDashboardState";

/** One resource list: table/grid plus a label-selector filter. State resets per view (keyed). */
function ResourceKindView({ s, type }: { s: DashboardState; type: ResourceType }) {
  const [selector, setSelector] = useState("");
  const rows = s.resourceData[type] || [];
  const valid = parseLabelSelector(selector).ok;
  const m = useSelectorMatches(type, valid ? selector.trim() : "", rows.length);
  const shown = m.keys ? rows.filter((r) => m.keys!.has(rowKey(r as any))) : rows;
  const data = m.keys ? { ...s.resourceData, [type]: shown } : s.resourceData;
  const inNs = (r: any) => !s.selectedNamespace || !r.namespace || r.namespace === s.selectedNamespace;

  return (
    <>
      <LabelFilter
        value={selector}
        onChange={setSelector}
        matched={m.keys ? shown.filter(inNs).length : undefined}
        total={rows.filter(inNs).length}
        loading={m.loading}
        serverError={m.error}
      />
      <ResourceExplorer
        resourceType={type}
        resourceData={data}
        namespace={s.selectedNamespace}
        onYamlClick={s.openDrawer}
        formatAge={s.formatAge}
        renderTable={() => (
          <ResourceTable
            type={type}
            namespace={s.selectedNamespace}
            data={data[type]}
            highlightPodKey={s.highlightPodKey}
            formatAge={s.formatAge}
            onYamlClick={s.openDrawer}
          />
        )}
      />
    </>
  );
}

export function ViewRouter({ s }: { s: DashboardState }) {
  const { activeView, resourceData, nodes, namespaces } = s;
  const activeCrd = crdForView(activeView, s.crds);
  const isResourceKind = RESOURCE_KINDS.includes(activeView as ResourceType);
  const [overview, setOverview] = useOverviewMode();

  return (
    <>
      {activeView !== "home" && activeView !== "health" && (
        <div className={styles.viewHeader}>
          <h1 className={styles.viewTitle}>{viewTitle(activeView, s.crds)}</h1>
        </div>
      )}

      {activeView === "home" && overview === "map" && (
        <ClusterMap
          resourceData={resourceData}
          nodes={nodes || []}
          namespaces={namespaces || []}
          mode={overview}
          onModeChange={setOverview}
          onOpenDrawer={s.openDrawer}
        />
      )}

      {activeView === "home" && overview === "classic" && (
        <div className={mapStyles.classicBar}>
          <OverviewSwitch mode={overview} onChange={setOverview} />
        </div>
      )}
      {activeView === "home" && overview === "classic" && (
        <Home
          resourceData={resourceData}
          nodes={nodes || []}
          namespaces={namespaces || []}
          counts={s.counts}
          connectionState={s.connectionState}
          lastUpdated={s.lastUpdated}
          recent={s.recent}
          now={s.now}
          onViewSelect={s.setActiveView}
          onNamespaceSelect={s.setSelectedNamespace}
          onPodSelect={s.handlePodSelect}
          formatAge={s.formatAge}
          onExplainProblem={(context, seed) => s.openAI(context, seed)}
        />
      )}

      {activeView === "health" && (
        <HealthView
          resourceData={resourceData}
          nodes={nodes || []}
          onOpenDrawer={s.openDrawer}
          onExplain={(context, seed) => s.openAI(context, seed)}
        />
      )}

      {activeView === "events" && (
        <EventsFeed namespace={s.selectedNamespace} onOpen={s.openDrawer} />
      )}
      {activeView === "ops" && <OpsAgent />}

      {activeView === "namespaces" && (
        <NamespaceCanvas
          namespaces={namespaces || []}
          pods={resourceData.pods || []}
          selectedNamespace={s.selectedNamespace}
          onNamespaceSelect={s.setSelectedNamespace}
          onPodSelect={s.handlePodSelect}
          formatAge={s.formatAge}
        />
      )}

      {activeView === "nodes" && <NodeList nodes={nodes || []} onOpen={s.openDrawer} />}

      {isResourceKind && s.unavailable?.[activeView] !== undefined && (
        <div className={styles.permNote} role="status" data-testid="no-permission-note">
          No permission to list {viewTitle(activeView, s.crds).toLowerCase()}
          {s.unavailable[activeView] ? ` (HTTP ${s.unavailable[activeView]})` : ""}. This
          view is empty because the cluster did not allow it, not because none exist.
        </div>
      )}

      {isResourceKind && <ResourceKindView key={activeView} s={s} type={activeView as ResourceType} />}
      {activeView === "helm" && (
        <HelmReleases namespace={s.selectedNamespace} formatAge={s.formatAge} />
      )}

      {activeCrd && (
        <CustomResourceView
          key={activeCrd.name}
          crd={activeCrd}
          namespace={s.selectedNamespace}
          formatAge={s.formatAge}
          onOpen={s.openCustomDrawer}
        />
      )}
      {activeView.startsWith("crd:") && !activeCrd && (
        <div className={styles.emptyView}>
          This custom resource definition is no longer available.
        </div>
      )}
      {/* Topology view disabled for now (not shown on any view). */}
    </>
  );
}
