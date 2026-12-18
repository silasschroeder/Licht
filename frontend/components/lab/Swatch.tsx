"use client";
// 14px canvas legend swatch: the same paint code as the map, so legend and marks never drift apart.
import { useEffect, useRef } from "react";
import type { Status } from "@/lib/lab/graph";
import { paintLeaf, type Theme } from "@/lib/lab/draw";
import s from "./LabView.module.css";

export function Swatch({ kind, status, theme }: { kind: string; status: Status; theme: Theme | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c || !theme) return;
    const d = window.devicePixelRatio || 1; c.width = c.height = 14 * d;
    const ctx = c.getContext("2d")!; ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, 14, 14);
    if (kind === "ns" || kind === "app" || kind === "node") {
      ctx.setLineDash(kind !== "node" ? [2, 1.5] : []); ctx.strokeStyle = theme.text2; ctx.lineWidth = 1; ctx.strokeRect(1.5, 2.5, 11, 9);
      if (kind === "node") { ctx.fillStyle = theme.text2; ctx.fillRect(1.5, 2.5, 11, 2.5); }
    } else paintLeaf(ctx, theme, kind, status, 1.5, 1.5, 11, 11);
  }, [kind, status, theme]);
  return <canvas ref={ref} className={s.swatch} aria-hidden />;
}
