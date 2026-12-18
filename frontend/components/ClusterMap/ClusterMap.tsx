"use client";
// Cluster map: the /lab treemap on the app's live ResourceData, with the impact path in the side panel and
// the racks layout (pods grouped by node) as a toggle. Enter / click opens the existing resource drawer.
import { useCallback, useEffect, useState } from "react";
import LabView from "@/components/lab/LabView";
import { racksLayout, treemapLayout } from "@/lib/lab/layouts";
import type { Entity } from "@/lib/lab/graph";
import { useClusterGraph } from "@/hooks/useClusterGraph";
import type { Namespace, Node, ResourceData } from "@/types/kubernetes";
import { OverviewSwitch } from "./OverviewSwitch";
import type { OverviewMode } from "./useOverviewMode";
import s from "./ClusterMap.module.css";

const DRAWER_KIND: Record<string, string> = { node: "Node", ns: "Namespace", PVC: "PersistentVolumeClaim", PV: "PersistentVolume" };
const GROUPS = { workloads: { layout: treemapLayout, legend: ["ns", "Deployment", "StatefulSet", "DaemonSet", "Job", "Pod", "Service", "PVC"] }, nodes: { layout: racksLayout, legend: ["node", "Pod"] } };
type Group = keyof typeof GROUPS;
const GROUP_KEY = "licht-map-group";

interface Props {
  resourceData: ResourceData;
  nodes: Node[];
  namespaces: Namespace[];
  mode: OverviewMode;
  onModeChange: (m: OverviewMode) => void;
  onOpenDrawer: (kind: string, namespace: string | null, name: string) => void;
}

export function ClusterMap({ resourceData, nodes, namespaces, mode, onModeChange, onOpenDrawer }: Props) {
  const graph = useClusterGraph(resourceData, nodes, namespaces);
  const [group, setGroupState] = useState<Group>("workloads");
  useEffect(() => { if (localStorage.getItem(GROUP_KEY) === "nodes") setGroupState("nodes"); }, []);
  const setGroup = (g: Group) => { setGroupState(g); localStorage.setItem(GROUP_KEY, g); };

  const onOpen = useCallback((e: Entity) => {
    // pseudo-workloads ("(standalone)") and controllers we only inferred have no object to open
    if (e.workload && (e.kind === "Pod" || e.name.startsWith("("))) return;
    onOpenDrawer(DRAWER_KIND[e.kind] || e.kind, e.kind === "node" || e.kind === "ns" || e.kind === "PV" ? null : e.ns || null, e.name);
  }, [onOpenDrawer]);

  const toolbar = (
    <div className={s.toolbar}>
      <h1 className={s.title}>Cluster</h1>
      <OverviewSwitch mode={mode} onChange={onModeChange} />
      <span className={s.groupLabel} id="map-group-label">Group by</span>
      <div className={s.segment} role="radiogroup" aria-labelledby="map-group-label" data-testid="map-group">
        {(Object.keys(GROUPS) as Group[]).map((g) => (
          <button key={g} role="radio" aria-checked={group === g} className={group === g ? s.segOn : s.seg} onClick={() => setGroup(g)}>
            {g === "workloads" ? "Workloads" : "Nodes"}
          </button>
        ))}
      </div>
    </div>
  );

  const G = GROUPS[group];
  return <LabView key={group} name={group === "workloads" ? "Treemap" : "Racks"} layout={G.layout} legendKinds={G.legend} graph={graph} embedded toolbar={toolbar} onOpen={onOpen} />;
}
