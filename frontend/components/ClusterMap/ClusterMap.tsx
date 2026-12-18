"use client";
// Cluster map: the /lab treemap on the app's live ResourceData, with the impact path in the side panel and
// the racks layout (pods grouped by node) as a toggle. Enter / click opens the existing resource drawer.
import { useCallback, useEffect, useRef, useState } from "react";
import LabView from "@/components/lab/LabView";
import { appsLayout, racksLayout, treemapLayout } from "@/lib/lab/layouts";
import type { Entity } from "@/lib/lab/graph";
import { useClusterGraph } from "@/hooks/useClusterGraph";
import type { Namespace, Node, ResourceData } from "@/types/kubernetes";
import s from "./ClusterMap.module.css";

const DRAWER_KIND: Record<string, string> = { node: "Node", ns: "Namespace", PVC: "PersistentVolumeClaim", PV: "PersistentVolume" };
const WORKLOAD_LEGEND = ["Deployment", "StatefulSet", "DaemonSet", "Job", "Pod", "Service", "PVC"];
const GROUPS = {
  workloads: { layout: treemapLayout, legend: ["ns", ...WORKLOAD_LEGEND], label: "Workloads", view: "Treemap" },
  nodes: { layout: racksLayout, legend: ["node", "Pod"], label: "Nodes", view: "Racks" },
  apps: { layout: appsLayout, legend: ["app", ...WORKLOAD_LEGEND], label: "Apps", view: "Apps" },
};
type Group = keyof typeof GROUPS;
const GROUP_KEY = "licht-map-group";
// B-017 stored the removed Map/Classic switch here; drop the stale key.
const STALE_OVERVIEW_KEY = "licht-overview";

interface Props {
  resourceData: ResourceData;
  nodes: Node[];
  namespaces: Namespace[];
  onOpenDrawer: (kind: string, namespace: string | null, name: string) => void;
}

export function ClusterMap({ resourceData, nodes, namespaces, onOpenDrawer }: Props) {
  const graph = useClusterGraph(resourceData, nodes, namespaces);
  const refocusSegment = useRef(false);
  const [group, setGroupState] = useState<Group>("workloads");
  useEffect(() => { localStorage.removeItem(STALE_OVERVIEW_KEY); const saved = localStorage.getItem(GROUP_KEY); if (saved === "nodes" || saved === "apps") setGroupState(saved); }, []);
  const setGroup = (g: Group) => { setGroupState(g); localStorage.setItem(GROUP_KEY, g); };

  const onOpen = useCallback((e: Entity) => {
    // pseudo-workloads ("(standalone)") and controllers we only inferred have no object to open
    if (e.kind === "app" || (e.workload && (e.kind === "Pod" || e.name.startsWith("(")))) return;
    onOpenDrawer(DRAWER_KIND[e.kind] || e.kind, e.kind === "node" || e.kind === "ns" || e.kind === "PV" ? null : e.ns || null, e.name);
  }, [onOpenDrawer]);

  // WAI-ARIA radiogroup: one tab stop, arrows move the selection (and focus) between options
  const onSegmentKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const keys = Object.keys(GROUPS) as Group[], d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = keys[(keys.indexOf(group) + d + keys.length) % keys.length];
    setGroup(next);
    refocusSegment.current = true;
  };
  // LabView is keyed by group, so the toolbar remounts: put focus back on the selected option after the commit
  useEffect(() => {
    if (!refocusSegment.current) return;
    refocusSegment.current = false;
    document.querySelector<HTMLButtonElement>('[data-testid="map-group"] [aria-checked="true"]')?.focus();
  }, [group]);

  const toolbar = (
    <div className={s.toolbar}>
      <h1 className={s.title}>Cluster</h1>
      <span className={s.groupLabel} id="map-group-label">Group by</span>
      <div className={s.segment} role="radiogroup" aria-labelledby="map-group-label" data-testid="map-group" onKeyDown={onSegmentKey}>
        {(Object.keys(GROUPS) as Group[]).map((g) => (
          <button key={g} role="radio" aria-checked={group === g} tabIndex={group === g ? 0 : -1} className={group === g ? s.segOn : s.seg} onClick={() => setGroup(g)}>
            {GROUPS[g].label}
          </button>
        ))}
      </div>
    </div>
  );

  const G = GROUPS[group];
  return <LabView key={group} name={G.view} layout={G.layout} legendKinds={G.legend} graph={graph} embedded toolbar={toolbar} onOpen={onOpen} />;
}
