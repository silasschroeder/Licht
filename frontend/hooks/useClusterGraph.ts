"use client";
// Live cluster graph for the cluster map: rebuilt from the app's ResourceData at most every THROTTLE_MS,
// so the 10k-event SSE SYNC burst costs a handful of rebuilds instead of one per event.
import { useEffect, useRef, useState } from "react";
import type { Namespace, Node, ResourceData } from "@/types/kubernetes";
import { deriveProblems } from "@/lib/health";
import { buildGraph, type Graph } from "@/lib/lab/graph";
import { toTopology } from "@/lib/clusterMap/fromResourceData";

const THROTTLE_MS = 1000;

export function buildLiveGraph(data: ResourceData, nodes: Node[], namespaces: Namespace[]): Graph {
  // deriveProblems on the real ResourceData: the same call HealthView makes, so both agree on "broken".
  return buildGraph(toTopology(data, nodes, namespaces), deriveProblems(data, nodes));
}

export function useClusterGraph(data: ResourceData, nodes: Node[], namespaces: Namespace[]): Graph | null {
  const [graph, setGraph] = useState<Graph | null>(null);
  const latest = useRef({ data, nodes, namespaces });
  latest.current = { data, nodes, namespaces };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastBuild = useRef(0);

  useEffect(() => {
    if (timer.current) return; // a rebuild is already scheduled and will read the latest inputs
    const wait = Math.max(0, lastBuild.current + THROTTLE_MS - Date.now());
    timer.current = setTimeout(() => {
      timer.current = null;
      lastBuild.current = Date.now();
      const { data: d, nodes: n, namespaces: ns } = latest.current;
      setGraph(buildLiveGraph(d, n, ns));
    }, wait);
  }, [data, nodes, namespaces]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  return graph;
}
