"use client";

import ResourceTable from "../../components/ResourceTable";
import { NamespaceCanvas } from "../../components/NamespaceCanvas";
import { ResourceExplorer } from "../../components/ResourceExplorer";
import { Home } from "../../components/Home";
import { ClusterMap, OverviewSwitch, useOverviewMode } from "../../components/ClusterMap";
import mapStyles from "../../components/ClusterMap/ClusterMap.module.css";
import { HealthView } from "../../components/HealthView";
import type { ResourceType } from "@/types/kubernetes";
import styles from "../page.module.css";
import { CustomResourceView } from "../../components/CustomResources";
import { HelmReleases } from "../../components/HelmReleases";
import { RESOURCE_KINDS, viewTitle, crdForView } from "./viewConfig";
import type { DashboardState } from "./useDashboardState";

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

      {activeView === "nodes" && (
        <ul className={styles.nodeList}>
          {(nodes || []).map((node) => (
            <li key={node.name} className={styles.nodeRow}>
              <button
                className={styles.nodeName}
                onClick={() => s.openDrawer("Node", null, node.name)}
              >
                {node.name}
              </button>
              <span className={styles.nodeMeta}>{node.status || "-"}</span>
              <span className={styles.nodeMeta}>{node.roles || "-"}</span>
              <span className={styles.nodeMeta}>{node.version || "-"}</span>
              <span className={styles.nodeMeta}>{node.age || "-"}</span>
            </li>
          ))}
          {(nodes || []).length === 0 && (
            <li className={styles.emptyView}>no nodes visible</li>
          )}
        </ul>
      )}

      {isResourceKind && s.unavailable?.[activeView] !== undefined && (
        <div className={styles.permNote} role="status" data-testid="no-permission-note">
          No permission to list {viewTitle(activeView, s.crds).toLowerCase()}
          {s.unavailable[activeView] ? ` (HTTP ${s.unavailable[activeView]})` : ""}. This
          view is empty because the cluster did not allow it, not because none exist.
        </div>
      )}

      {isResourceKind && (
        <ResourceExplorer
          resourceType={activeView as ResourceType}
          resourceData={resourceData}
          namespace={s.selectedNamespace}
          onYamlClick={s.openDrawer}
          formatAge={s.formatAge}
          renderTable={() => (
            <ResourceTable
              type={activeView as ResourceType}
              namespace={s.selectedNamespace}
              data={resourceData[activeView as ResourceType]}
              highlightPodKey={s.highlightPodKey}
              formatAge={s.formatAge}
              onYamlClick={s.openDrawer}
            />
          )}
        />
      )}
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
