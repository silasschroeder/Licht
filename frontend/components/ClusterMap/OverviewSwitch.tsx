"use client";
import type { OverviewMode } from "./useOverviewMode";
import s from "./ClusterMap.module.css";

/** Segmented Map | Classic switch shown on both overviews, so either is one click from the other. */
export function OverviewSwitch({ mode, onChange }: { mode: OverviewMode; onChange: (m: OverviewMode) => void }) {
  return (
    <div className={s.segment} role="radiogroup" aria-label="Overview" data-testid="overview-switch">
      {(["map", "classic"] as const).map((m) => (
        <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? s.segOn : s.seg} onClick={() => onChange(m)}>
          {m === "map" ? "Map" : "Classic"}
        </button>
      ))}
    </div>
  );
}
