"use client";
// Impact path for the selected item: the flow prototype's Service -> Workload -> Pod -> PVC -> PV chain,
// rendered as text so it answers "what does this affect" without leaving the treemap.
import type { Blast, Graph, Status } from "@/lib/lab/graph";
import { isBroken } from "@/lib/lab/graph";
import type { Theme } from "@/lib/lab/draw";
import { Swatch } from "./Swatch";
import s from "./LabView.module.css";

const STAGES: { label: string; kind: string; test: (id: string) => boolean }[] = [
  { label: "Services", kind: "Service", test: (id) => id.startsWith("svc/") },
  { label: "Workloads", kind: "Deployment", test: (id) => id.startsWith("wl/") },
  { label: "Pods", kind: "Pod", test: (id) => id.startsWith("pod/") },
  { label: "Claims", kind: "PVC", test: (id) => id.startsWith("pvc/") },
  { label: "Volumes", kind: "PV", test: (id) => id.startsWith("pv/") },
];
const SHOW = 4;

export function ImpactPath({ graph, impact, onPick, theme }: { graph: Graph; impact: Blast; onPick: (id: string) => void; theme: Theme | null }) {
  const ids = [impact.root, ...impact.affected];
  // broken first, so the stage preview shows what matters
  const byStage = STAGES.map((st) => {
    const items = ids.filter(st.test).map((id) => graph.entities.get(id)!).filter(Boolean);
    items.sort((a, b) => Number(isBroken(b.status)) - Number(isBroken(a.status)) || a.name.localeCompare(b.name));
    return { ...st, items, broken: items.filter((e) => isBroken(e.status)).length };
  }).filter((st) => st.items.length);
  if (!byStage.length) return null;
  return (
    <section className={s.path} aria-label="Impact path" data-testid="impact-path">
      <h3 className={s.legendHead}>What it touches</h3>
      <ol className={s.pathList}>
        {byStage.map((st) => (
          <li key={st.label} className={s.pathStage}>
            <div className={s.pathHead}>
              <span>{st.label}</span>
              <span className={st.broken ? s.loud : s.pathCount}>{st.broken ? `${st.broken} of ${st.items.length} broken` : st.items.length}</span>
            </div>
            <ul className={s.pathItems}>
              {st.items.slice(0, SHOW).map((e) => (
                <li key={e.id}>
                  <button className={e.id === impact.root ? s.pathRoot : s.pathItem} onClick={() => onPick(e.id)} title={`${e.kind} ${e.name}${e.reason ? `: ${e.reason}` : ""}`}>
                    <Swatch kind={e.kind === "node" || e.kind === "ns" ? "Pod" : e.kind} status={e.status as Status} theme={theme} />
                    <span className={s.pathName}>{e.name}</span>
                  </button>
                </li>
              ))}
              {st.items.length > SHOW && <li className={s.pathMore}>+{st.items.length - SHOW} more</li>}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}
