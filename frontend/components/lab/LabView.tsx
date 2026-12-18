"use client";
// Shared shell for the /lab prototypes and the main app's cluster map: data load, Canvas 2D renderer, camera,
// keyboard model, side panel (with the impact path), hidden a11y mirror.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTheme } from "@/hooks/useTheme";
import { loadTopology } from "@/lib/lab/topology";
import { buildGraph, blastRadius, isBroken, type Blast, type Entity, type Graph, type Status } from "@/lib/lab/graph";
import { ImpactPath } from "./ImpactPath";
import { Swatch } from "./Swatch";
import type { Layout, LayoutFn, Mark } from "@/lib/lab/layouts";
import { readTheme, statusColor, shapePath, kindDetail, glyphPath, hatch, notch, qmark, paintLeaf, STATUS_LABEL, type Theme } from "@/lib/lab/draw";
import s from "./LabView.module.css";

interface Cam { x: number; y: number; k: number }
const STATUSES: Status[] = ["ok", "warn", "pending", "failed", "succeeded", "unknown"];
const PROTOS = [{ href: "/lab/treemap", name: "Treemap" }, { href: "/lab/racks", name: "Racks" }, { href: "/lab/flow", name: "Flow" }];
const KIND_NAME: Record<string, string> = { ns: "Namespace", app: "Application", node: "Node", Pod: "Pod" };

interface LabStats { firstRenderMs?: number; draws: number[]; focusId?: string; focusAt?: number; broken: string[]; level: number; pan: (dx: number, dy: number) => void; zoom: (f: number) => void; marks: number }
declare global { interface Window { __lab?: LabStats } }


interface LabViewProps {
  name: string; layout: LayoutFn; legendKinds: string[];
  /** live graph supplied by the caller (main app); undefined -> load the /api/topology snapshot (lab) */
  graph?: Graph | null;
  /** render inside the app shell: no lab tabs or theme button, `toolbar` in their place */
  embedded?: boolean;
  toolbar?: ReactNode;
  /** open the resource drawer for an entity (Enter on a leaf, click on a pod, `o`, panel button) */
  onOpen?: (e: Entity) => void;
}

// An app spans namespaces: list its workload count, pod count and namespaces in the side panel.
function AppFacts({ graph, app }: { graph: Graph; app: string }) {
  const wids = graph.appWorkloads.get(app) || [];
  const nss = new Set<string>(); let pods = 0;
  for (const w of wids) { nss.add(graph.entities.get(w)!.ns || ""); pods += graph.workloadPods.get(w)?.length || 0; }
  return <><dt>Workloads</dt><dd>{wids.length}</dd><dt>Pods</dt><dd>{pods}</dd><dt>Namespaces</dt><dd>{[...nss].sort().join(", ")}</dd></>;
}

export default function LabView({ name, layout: layoutFn, legendKinds, graph: liveGraph, embedded, toolbar, onOpen }: LabViewProps) {
  const { theme: themeName, toggle } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<Graph | null>(null);
  const graph = liveGraph !== undefined ? liveGraph : loaded;
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [theme, setTheme] = useState<Theme | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  // the blast radius is keyed by its root so it is recomputed against every live graph update
  const [blastRoot, setBlastRoot] = useState<string | null>(null);
  const blast: Blast | null = useMemo(() => (graph && blastRoot && graph.entities.has(blastRoot) ? blastRadius(graph, blastRoot) : null), [graph, blastRoot]);
  const setBlast = (b: Blast | null) => setBlastRoot(b ? b.root : null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [level, setLevel] = useState(1);
  const cam = useRef<Cam>({ x: 0, y: 0, k: 1 });
  const fitK = useRef(1);
  const anim = useRef<{ from: Cam; to: Cam; t0: number } | null>(null);
  const raf = useRef(0);
  const stats = useRef<LabStats>({ draws: [], broken: [], level: 1, pan: () => {}, zoom: () => {}, marks: 0 });

  useEffect(() => {
    if (liveGraph !== undefined) return;
    loadTopology(window.location.search).then((t) => setLoaded(buildGraph(t))).catch((e) => setError(String(e.message || e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Canvas cannot read CSS variables: re-read tokens whenever data-theme flips.
  useEffect(() => {
    setTheme(readTheme());
    const mo = new MutationObserver(() => setTheme(readTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout: Layout | null = useMemo(() => (graph && size ? layoutFn(graph, size.w, size.h) : null), [graph, size, layoutFn]);
  const byId = useMemo(() => new Map((layout?.marks || []).map((m) => [m.id, m])), [layout]);
  // a badge repeated on several workloads (one Service selecting two) has a unique mark id and `ref` = entity id
  const ref = (id: string) => byId.get(id)?.ref ?? id;
  const brokenMarks = useMemo(() => (graph && layout ? graph.broken.filter((id) => byId.has(id)) : []), [graph, layout, byId]);
  // `/` search: marks whose name (or namespace) contains the query; everything else is dimmed
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !layout || !graph) return null;
    const out: Mark[] = [];
    for (const m of layout.marks) {
      const e = graph.entities.get(ref(m.id));
      if ((e?.name || m.label || "").toLowerCase().includes(q) || (!m.container && (e?.ns || "").toLowerCase() === q)) out.push(m);
    }
    return out;
  }, [query, layout, graph]);
  const matchIds = useMemo(() => (matches ? new Set(matches.map((m) => m.id)) : null), [matches]);

  const [l2, l3] = layout?.levels || [2.5, 10];
  const levelOf = (k: number) => (k / fitK.current < l2 ? 1 : k / fitK.current < l3 ? 2 : 3);

  const draw = useCallback(() => {
    const c = canvasRef.current, t = theme;
    if (!c || !t || !layout || !size) return;
    const t0 = performance.now();
    const d = window.devicePixelRatio || 1;
    if (c.width !== size.w * d || c.height !== size.h * d) { c.width = size.w * d; c.height = size.h * d; }
    const ctx = c.getContext("2d")!;
    const { x: cx, y: cy, k } = cam.current, px = 1 / k;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = t.bg; ctx.fillRect(0, 0, size.w, size.h);
    ctx.setTransform(d * k, 0, 0, d * k, -cx * k * d, -cy * k * d);
    const vx0 = cx, vy0 = cy, vx1 = cx + size.w / k, vy1 = cy + size.h / k;
    const visible = (m: Mark) => m.x + m.w >= vx0 && m.x <= vx1 && m.y + m.h >= vy0 && m.y <= vy1;
    const labels: Mark[] = [];
    const affected = blast?.affected;

    // 1. containers (namespace = dashed, node = solid with header bar, workload = solid thin)
    for (const m of layout.marks) {
      if (!m.container || !visible(m) || m.w * k < 2) continue;
      const broken = isBroken(m.status);
      ctx.beginPath();
      if (m.kind === "ns" || m.kind === "app") {
        ctx.rect(m.x, m.y, m.w, m.h); ctx.setLineDash([4 * px, 3 * px]); ctx.lineWidth = px; ctx.strokeStyle = t.borderStrong; ctx.stroke(); ctx.setLineDash([]);
      } else if (m.kind === "node") {
        ctx.roundRect(m.x, m.y, m.w, m.h, 4); ctx.fillStyle = t.card; ctx.fill();
        if (m.status === "unknown" || m.status === "pending") { ctx.fillStyle = hatch(ctx, statusColor(t, m.status), t.card, k); ctx.globalAlpha = 0.35; ctx.fill(); ctx.globalAlpha = 1; }
        ctx.lineWidth = (broken || m.status === "unknown" ? 1.5 : 1) * px; ctx.strokeStyle = m.status === "ok" ? t.borderStrong : statusColor(t, m.status);
        if (m.status === "unknown") ctx.setLineDash([1.5 * px, 2 * px]);
        ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = m.status === "ok" ? t.borderStrong : statusColor(t, m.status); ctx.fillRect(m.x, m.y, m.w, Math.min(3, 4 * px));
      } else {
        ctx.rect(m.x, m.y, m.w, m.h); ctx.fillStyle = t.card; ctx.fill(); ctx.lineWidth = (broken ? 1.5 : 1) * px; ctx.strokeStyle = broken ? statusColor(t, m.status) : t.border; ctx.stroke();
      }
      if ((m.header || 0) * k >= 9) labels.push(m);
    }

    // 2. links (flow): resting links quiet, broken links dashed failed, path of focus/blast in focus colour
    for (const l of layout.links) {
      if (Math.max(l.y1, l.y2) < vy0 || Math.min(l.y1, l.y2) > vy1) continue;
      const hot = !!affected && (affected.has(l.a) || l.a === blast!.root) && (affected.has(l.b) || l.b === blast!.root);
      ctx.beginPath(); ctx.moveTo(l.x1, l.y1); ctx.bezierCurveTo((l.x1 + l.x2) / 2, l.y1, (l.x1 + l.x2) / 2, l.y2, l.x2, l.y2);
      ctx.lineWidth = (hot ? 2 : 1) * px; ctx.strokeStyle = hot ? t.focus : l.broken ? t.failed : t.borderStrong;
      ctx.setLineDash(l.broken ? [4 * px, 3 * px] : []); ctx.stroke(); ctx.setLineDash([]);
    }

    // 3. leaves batched by status (one path per status), pods are squares
    const buckets = new Map<Status, Mark[]>(STATUSES.map((st) => [st, []]));
    const others: Mark[] = [];
    for (const m of layout.marks) {
      if (m.container || !visible(m)) continue;
      if (m.kind === "Pod") buckets.get(m.status)!.push(m); else others.push(m);
    }
    for (const st of STATUSES) {
      const ms = buckets.get(st)!; if (!ms.length) continue;
      const col = statusColor(t, st), grow = st === "failed" ? px : 0; // failures 1 screen px larger
      ctx.beginPath();
      for (const m of ms) ctx.rect(m.x - grow, m.y - grow, m.w + 2 * grow, m.h + 2 * grow);
      ctx.lineWidth = px; ctx.setLineDash([]);
      if (st === "ok") { ctx.globalAlpha = t.dark ? 0.32 : 0.42; /* healthy is quiet */ ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1; }
      else if (st === "pending") { ctx.fillStyle = hatch(ctx, col, t.card, k); ctx.fill(); ctx.strokeStyle = col; ctx.stroke(); }
      else if (st === "failed") { ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = t.bg; ctx.stroke(); }
      else if (st === "warn") { ctx.fillStyle = col; ctx.fill(); }
      else if (st === "succeeded") { ctx.strokeStyle = col; ctx.stroke(); }
      else { ctx.setLineDash([1.5 * px, 1.5 * px]); ctx.strokeStyle = col; ctx.stroke(); ctx.setLineDash([]); }
      const big = ms.filter((m) => m.w * k >= 8);
      if (big.length && (st === "failed" || st === "succeeded")) {
        ctx.beginPath(); for (const m of big) glyphPath(ctx, st, m.x, m.y, m.w, m.h);
        ctx.strokeStyle = st === "failed" ? t.bg : col; ctx.lineWidth = 1.5 * px; ctx.stroke();
      }
      if (st === "warn") for (const m of big) notch(ctx, t, m.x, m.y, m.w, m.h);
      if (st === "unknown") for (const m of big) qmark(ctx, t, m.x, m.y, m.w, m.h, px);
      for (const m of ms) if (m.w * k >= 44) labels.push(m);
    }
    for (const m of others) {
      if (m.w * k < 1) continue;
      paintLeaf(ctx, t, m.kind, m.status, m.x, m.y, m.w, m.h, px);
      if (m.h * k >= 9 && m.label) labels.push(m);
    }

    // 4. kind glyph in workload headers (treemap): hexagon / triangle etc. so form says what the box is
    for (const m of labels) {
      if (!m.container || m.kind === "ns" || m.kind === "app" || m.kind === "node") continue;
      const hs = m.header! * 0.8;
      ctx.beginPath(); shapePath(ctx, m.kind, m.x + m.header! * 0.15, m.y + m.header! * 0.1, hs, hs);
      ctx.strokeStyle = isBroken(m.status) ? statusColor(t, m.status) : t.text2; ctx.lineWidth = 1.25 * px; ctx.stroke();
      ctx.beginPath(); kindDetail(ctx, m.kind, m.x + m.header! * 0.15, m.y + m.header! * 0.1, hs, hs); ctx.stroke();
    }

    // 4b. search: dim leaves that do not match (containers stay so the structure is still readable)
    if (matchIds) {
      ctx.beginPath();
      for (const m of layout.marks) if (!m.container && visible(m) && !matchIds.has(m.id) && !(m.parent && matchIds.has(m.parent))) ctx.rect(m.x - px, m.y - px, m.w + 2 * px, m.h + 2 * px);
      ctx.globalAlpha = 0.78; ctx.fillStyle = t.bg; ctx.fill(); ctx.globalAlpha = 1;
    }

    // 5. blast radius: affected marks outlined in failed colour (static; no pulse so reduced-motion is respected)
    if (affected) {
      ctx.beginPath();
      for (const id of affected) { const m = byId.get(id); if (m && visible(m)) ctx.rect(m.x - 1.5 * px, m.y - 1.5 * px, m.w + 3 * px, m.h + 3 * px); }
      ctx.strokeStyle = t.failed; ctx.lineWidth = 1.5 * px; ctx.setLineDash([3 * px, 2 * px]); ctx.stroke(); ctx.setLineDash([]);
    }

    // 6. focus ring: 1px bg gap + 2px focus colour
    const fm = focus ? byId.get(focus) : null;
    if (fm) {
      ctx.lineWidth = 1 * px; ctx.strokeStyle = t.bg; ctx.strokeRect(fm.x - 1.5 * px, fm.y - 1.5 * px, fm.w + 3 * px, fm.h + 3 * px);
      ctx.lineWidth = 2 * px; ctx.strokeStyle = t.focus; ctx.strokeRect(fm.x - 3 * px, fm.y - 3 * px, fm.w + 6 * px, fm.h + 6 * px);
    }

    // 7. labels in screen space (fixed px size, so zooming changes what is legible, not how big text gets)
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.textBaseline = "middle"; ctx.textAlign = "left";
    let drawn = 0;
    for (const m of labels) {
      if (drawn > 600 || !m.label) continue;
      const sx = (m.x - cx) * k, sy = (m.y - cy) * k, sw = m.w * k, sh = m.h * k;
      if (m.container) {
        const hh = m.header! * k, fs = Math.min(12, hh * 0.75);
        const grp = m.kind === "ns" || m.kind === "app", gx = grp || m.kind === "node" ? 4 : hh + 2;
        ctx.font = `${grp ? 600 : 500} ${fs}px ${t.sans}`; ctx.fillStyle = grp ? t.text : t.text2;
        let text = m.label; const maxW = sw - gx - 6;
        if (maxW < 20) continue;
        if (ctx.measureText(text).width > maxW) { while (text.length > 2 && ctx.measureText(text + "...").width > maxW) text = text.slice(0, -1); text += "..."; }
        ctx.fillText(text, sx + gx, sy + (m.kind === "node" ? hh * 0.62 : hh / 2));
      } else if (m.kind === "Pod") {
        ctx.font = `10px ${t.mono}`; ctx.fillStyle = m.status === "failed" || m.status === "warn" ? t.bg : t.text;
        const tail = m.label.slice(-Math.max(3, Math.floor(sw / 6.5) - 1));
        ctx.fillText(tail, sx + 3, sy + sh - 7);
      } else {
        ctx.font = `${Math.min(12, sh * 0.85)}px ${t.sans}`; ctx.fillStyle = t.text;
        ctx.fillText(m.label, sx + sw + 6, sy + sh / 2);
      }
      drawn++;
    }
    const dt = performance.now() - t0;
    const st = stats.current;
    st.draws.push(dt); if (st.draws.length > 2000) st.draws.shift();
    if (st.firstRenderMs === undefined) st.firstRenderMs = performance.now();
  }, [theme, layout, size, blast, focus, byId, matchIds]);

  // the rAF loop must always paint with the latest focus/blast/theme, not the closure it started with
  const drawRef = useRef(draw);
  drawRef.current = draw;

  const request = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(function step(now) {
      raf.current = 0;
      const a = anim.current;
      if (a) {
        const p = Math.min(1, (now - a.t0) / 260), e = 1 - (1 - p) ** 3;
        cam.current = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e, k: a.from.k + (a.to.k - a.from.k) * e };
        if (p < 1) raf.current = requestAnimationFrame(step); else anim.current = null;
      }
      drawRef.current();
      const lv = levelOf(cam.current.k);
      stats.current.level = lv;
      setLevel(lv);
    });
  }, [draw]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { request(); }, [request]);

  const moveCam = useCallback((to: Cam, animate = true) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (animate && !reduce) anim.current = { from: { ...cam.current }, to, t0: performance.now() };
    else { anim.current = null; cam.current = to; }
    request();
  }, [request]);

  const fitTo = useCallback((r: { x: number; y: number; w: number; h: number } | null, animate = true) => {
    if (!size || !layout) return;
    const box = r || { x: 0, y: 0, w: layout.width, h: layout.fit === "width" ? size.h / (size.w / layout.width) : layout.height };
    const pad = r ? 0.12 : 0.02;
    const k = Math.min(size.w / (box.w * (1 + 2 * pad)), size.h / (box.h * (1 + 2 * pad)));
    moveCam({ k, x: box.x + box.w / 2 - size.w / 2 / k, y: box.y + box.h / 2 - size.h / 2 / k }, animate);
  }, [size, layout, moveCam]);

  // fit when the layout first appears, the viewport resizes or the layout kind changes; a live data update
  // relayouts in place and keeps the camera, so the view does not jump under the user's pointer
  const fitted = useRef<string>("");
  useEffect(() => {
    if (!layout || !size) return;
    fitK.current = layout.fit === "width" ? size.w / (layout.width * 1.04) : Math.min(size.w / (layout.width * 1.04), size.h / (layout.height * 1.04));
    const key = `${name}:${size.w}x${size.h}`;
    if (fitted.current !== key) { fitted.current = key; fitTo(null, false); } else request();
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomAt = useCallback((f: number, sx: number, sy: number) => {
    const c = cam.current, k = Math.max(fitK.current * 0.5, Math.min(c.k * f, fitK.current * 200));
    const wx = c.x + sx / c.k, wy = c.y + sy / c.k;
    moveCam({ k, x: wx - sx / k, y: wy - sy / k }, false);
  }, [moveCam]);

  useEffect(() => {
    const st = stats.current;
    st.broken = brokenMarks; st.marks = layout?.marks.length || 0;
    st.pan = (dx, dy) => moveCam({ ...cam.current, x: cam.current.x + dx / cam.current.k, y: cam.current.y + dy / cam.current.k }, false);
    st.zoom = (f) => size && zoomAt(f, size.w / 2, size.h / 2);
    window.__lab = st;
  }, [brokenMarks, layout, moveCam, zoomAt, size]);
  // the perf hooks close over the layout (10k marks): drop them when the map unmounts so it can be collected
  useEffect(() => () => {
    if (window.__lab === stats.current) delete window.__lab;
    if (raf.current) cancelAnimationFrame(raf.current);
  }, []);

  const focusOn = useCallback((id: string | null, zoom: "self" | "parent" | "none" = "none") => {
    setFocus(id);
    const st = stats.current; st.focusId = id || undefined; st.focusAt = performance.now();
    const m = id ? byId.get(id) : null;
    if (!m) return;
    const target = zoom === "self" ? m : zoom === "parent" && m.parent ? byId.get(m.parent) || null : null;
    if (zoom === "none" || !size) return;
    const box = target || m;
    // a wide parent (flow band) would not zoom in at all: centre on the item at zoom level 2 instead
    if (Math.min(size.w / box.w, size.h / box.h) < fitK.current * l2) {
      const k = fitK.current * (layout?.focusZoom || 4), vw = size.w / k, vh = size.h / k;
      // keep the view inside the layout so neighbours fill the screen instead of empty margin
      const clamp = (v: number, max: number) => Math.max(-12, Math.min(v, max));
      const x = clamp(m.x + m.w / 2 - vw / 2, (layout?.width || 0) - vw + 12);
      const y = clamp(m.y + m.h / 2 - vh / 2, (layout?.height || 0) - vh + 12);
      moveCam({ k, x, y });
    } else fitTo(box);
  }, [byId, fitTo, size, moveCam, layout, l2]);

  const children = useCallback((id: string) => layout?.marks.filter((m) => m.parent === id) || [], [layout]);

  const step = useCallback((dir: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown") => {
    if (!layout) return;
    const cur = focus ? byId.get(focus) : null;
    if (!cur) { const first = layout.marks.find((m) => m.depth === 1); if (first) focusOn(first.id); return; }
    const sib = layout.marks.filter((m) => m.depth === cur.depth && m.parent === cur.parent && m !== cur);
    const pool = sib.length ? sib : layout.marks.filter((m) => m.depth === cur.depth && m !== cur);
    const [ux, uy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[dir];
    const ccx = cur.x + cur.w / 2, ccy = cur.y + cur.h / 2;
    let best: Mark | null = null, bestScore = Infinity;
    for (const m of pool) {
      const dx = m.x + m.w / 2 - ccx, dy = m.y + m.h / 2 - ccy, along = dx * ux + dy * uy;
      if (along <= 0.5) continue;
      const score = along + 2 * Math.abs(dx * uy - dy * ux);
      if (score < bestScore) { bestScore = score; best = m; }
    }
    if (best) {
      focusOn(best.id);
      const c = cam.current, sw = (size?.w || 0) / c.k, sh = (size?.h || 0) / c.k;
      if (best.x < c.x || best.y < c.y || best.x + best.w > c.x + sw || best.y + best.h > c.y + sh)
        moveCam({ ...c, x: best.x + best.w / 2 - sw / 2, y: best.y + best.h / 2 - sh / 2 });
    }
  }, [layout, focus, byId, focusOn, size, moveCam]);

  const onKey = (e: React.KeyboardEvent) => {
    if (!graph || !layout) return;
    const cur = focus ? byId.get(focus) : null;
    if (e.key.startsWith("Arrow")) { e.preventDefault(); step(e.key as "ArrowLeft"); }
    else if (e.key === "/" && embedded) { e.preventDefault(); searchRef.current?.focus(); }
    else if (e.key === "o" && onOpen && cur) { const en = graph.entities.get(ref(cur.id)); if (en) onOpen(en); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (!cur) { focusOn(layout.marks.find((m) => m.depth === 1)?.id || null); return; }
      const kids = children(cur.id);
      // a leaf (pod, service, volume) has nothing to zoom into: Enter opens its resource drawer
      if (!kids.length && onOpen) { const en = graph.entities.get(ref(cur.id)); if (en) onOpen(en); return; }
      fitTo(cur);
      if (kids.length) focusOn((kids.find((m) => isBroken(m.status)) || kids[0]).id);
    } else if (e.key === "Escape" || e.key === "Backspace") {
      e.preventDefault();
      if (blast) { setBlast(null); return; }
      const parent = cur?.parent ? byId.get(cur.parent) : null;
      if (parent) { focusOn(parent.id); const gp = parent.parent ? byId.get(parent.parent) : null; fitTo(gp || null); }
      else fitTo(null);
    } else if (e.key === "n" || e.key === "N") {
      if (!brokenMarks.length) return;
      const i = focus ? brokenMarks.indexOf(focus) : -1;
      const len = brokenMarks.length;
      const next = brokenMarks[e.key === "N" ? (i < 0 ? len - 1 : (i - 1 + len) % len) : (i + 1) % len];
      focusOn(next, "parent");
      setBlast(blastRadius(graph, next));
    } else if (e.key === "b") {
      setBlast(blast || !focus ? null : blastRadius(graph, ref(focus)));
    } else if (e.key === "+" || e.key === "=") zoomAt(1.5, (size?.w || 0) / 2, (size?.h || 0) / 2);
    else if (e.key === "-") zoomAt(1 / 1.5, (size?.w || 0) / 2, (size?.h || 0) / 2);
  };

  // mouse: wheel zoom at cursor, drag to pan, click to focus the smallest mark under the pointer
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  useEffect(() => {
    const c = canvasRef.current; if (!c) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = c.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); };
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  }, [zoomAt]);
  const onDown = (e: React.PointerEvent) => { drag.current = { x: e.clientX, y: e.clientY, moved: false }; (e.target as Element).setPointerCapture(e.pointerId); };
  const onMove = (e: React.PointerEvent) => {
    const dr = drag.current; if (!dr) return;
    const dx = e.clientX - dr.x, dy = e.clientY - dr.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) dr.moved = true;
    if (dr.moved) { dr.x = e.clientX; dr.y = e.clientY; moveCam({ ...cam.current, x: cam.current.x - dx / cam.current.k, y: cam.current.y - dy / cam.current.k }, false); }
  };
  const onUp = (e: React.PointerEvent) => {
    const dr = drag.current; drag.current = null;
    if (!dr || dr.moved || !layout) return;
    const r = canvasRef.current!.getBoundingClientRect(), c = cam.current;
    const wx = c.x + (e.clientX - r.left) / c.k, wy = c.y + (e.clientY - r.top) / c.k;
    let hit: Mark | null = null;
    for (const m of layout.marks) if (wx >= m.x && wx <= m.x + m.w && wy >= m.y && wy <= m.y + m.h && (!hit || m.w * m.h < hit.w * hit.h)) hit = m;
    focusOn(hit?.id || null);
    if (hit && graph && isBroken(hit.status)) setBlast(blastRadius(graph, ref(hit.id))); else setBlast(null);
    // clicking a leaf opens it; containers only select, so the map can still be explored by clicking
    if (hit && !hit.container && onOpen && graph) { const en = graph.entities.get(ref(hit.id)); if (en) onOpen(en); }
  };

  useEffect(() => { request(); }, [focus, blast, request]);

  const ent = focus && graph ? graph.entities.get(ref(focus)) : null;
  const fm = focus ? byId.get(focus) : null;
  const crumbs: Mark[] = [];
  for (let m = fm; m; m = m.parent ? byId.get(m.parent) : undefined) crumbs.unshift(m);
  const siblings = fm ? (layout?.marks || []).filter((m) => m.depth === fm.depth && m.parent === fm.parent).slice(0, 200) : (layout?.marks || []).filter((m) => m.depth === 1).slice(0, 200);
  const describe = (m: Mark) => {
    const e = graph?.entities.get(ref(m.id));
    const parent = m.parent ? byId.get(m.parent) : null;
    return `${KIND_NAME[m.kind] || m.kind} ${e?.name || m.label}${parent ? ` in ${KIND_NAME[parent.kind] || parent.kind} ${graph?.entities.get(parent.id)?.name || parent.label}` : ""}, status ${e?.reason || STATUS_LABEL[m.status]}`;
  };
  const brokenCount = graph?.broken.length || 0, brokenHere = brokenMarks.length;
  // the flow prototype's Service -> Workload -> Pod -> PVC -> PV path, as text, for the selected item
  const impact = useMemo(() => (embedded && graph && focus && graph.entities.has(ref(focus)) ? blastRadius(graph, ref(focus)) : null), [embedded, graph, focus]);

  return (
    <div className={embedded ? s.embedded : s.root} data-testid={embedded ? "cluster-map" : undefined}>
      <header className={s.bar}>
        {embedded ? toolbar : <>
          <Link href="/lab" className={s.brand}>Licht lab</Link>
          <nav className={s.tabs} aria-label="Prototypes">
            {PROTOS.map((p) => <Link key={p.href} href={p.href} className={p.name === name ? s.tabOn : s.tab} aria-current={p.name === name ? "page" : undefined}>{p.name}</Link>)}
          </nav>
        </>}
        <p className={s.summary} role="status" data-testid="broken-summary">
          {!graph ? (error ? "" : "Loading cluster...") : brokenCount ? <><b className={s.loud}>{brokenCount} broken</b> <span>{brokenHere < brokenCount ? `${brokenHere} drawn in this view. ` : ""}Press <kbd>n</kbd> to jump to the worst</span></> : "Nothing broken"}
        </p>
        {embedded ? (
          <label className={s.search}>
            <span className={s.srOnly}>Search the map</span>
            <input
              ref={searchRef} type="search" value={query} placeholder="Search  /" data-testid="map-search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { setQuery(""); canvasRef.current?.focus(); }
                else if (e.key === "Enter" && matches?.length) { e.preventDefault(); canvasRef.current?.focus(); focusOn((matches.find((m) => !m.container) || matches[0]).id, "parent"); }
              }}
            />
            {matches && <span className={s.searchCount} aria-live="polite">{matches.length} match{matches.length === 1 ? "" : "es"}</span>}
          </label>
        ) : <button className={s.themeBtn} onClick={toggle} aria-label={`Switch to ${themeName === "dark" ? "light" : "dark"} theme`}>{themeName === "dark" ? "Light" : "Dark"}</button>}
      </header>
      <div className={s.body}>
        <div className={s.main}>
          <ol className={s.crumbs} aria-label="Location">
            <li>Cluster</li>
            {crumbs.map((m) => <li key={m.id}>{graph?.entities.get(ref(m.id))?.name || m.label}</li>)}
            <li className={s.zoom}>Zoom {level} of 3</li>
          </ol>
          <div className={s.stage} ref={wrapRef}>
            {error && <div className={s.error} role="alert">Could not load the cluster: {error}. Start Licht against licht-dev, or open this page with ?synthetic=10000.</div>}
            <canvas
              ref={canvasRef} className={s.canvas} tabIndex={0} role="application" aria-roledescription="cluster map"
              aria-label={`${name} cluster map. Arrows move, Enter zooms in, Escape zooms out, n jumps to the next broken item, b shows its blast radius, plus and minus zoom.`}
              aria-describedby="lab-live" onKeyDown={onKey} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
              style={{ width: size?.w, height: size?.h }} data-testid="lab-canvas"
            />
          </div>
        </div>
        <aside className={s.panel} aria-label="Details">
          {ent && fm ? (
            <>
              <h2 className={s.title}><Swatch kind={fm.kind === "ns" || fm.kind === "app" ? "Pod" : fm.kind} status={fm.status} theme={theme} />{ent.name}</h2>
              <p className={s.meta}>{KIND_NAME[ent.kind] || ent.kind}{ent.ns ? ` in ${ent.ns}` : ""}</p>
              <dl className={s.facts}>
                <dt>Status</dt><dd className={isBroken(ent.status) ? s.loud : undefined}>{ent.reason || STATUS_LABEL[ent.status]}</dd>
                {ent.pod && <><dt>Node</dt><dd>{ent.pod.node || "not scheduled"}</dd><dt>Ready</dt><dd>{ent.pod.ready}</dd><dt>Restarts</dt><dd>{ent.pod.restarts}</dd><dt>Owner</dt><dd>{ent.pod.ownerKind ? `${ent.pod.ownerKind} ${ent.pod.ownerName}` : "none"}</dd></>}
                {ent.workload && <><dt>Ready</dt><dd>{ent.workload.ready}/{ent.workload.desired}</dd><dt>Pods</dt><dd>{graph?.workloadPods.get(ent.id)?.length || 0}</dd></>}
                {ent.kind === "app" && graph && <AppFacts graph={graph} app={ent.name} />}
                {ent.kind === "node" && <><dt>Pods</dt><dd>{graph?.nodePods.get(ent.id)?.length || 0}</dd></>}
              </dl>
              {onOpen && ent.kind !== "app" && <button className={s.openBtn} onClick={() => onOpen(ent)} data-testid="map-open">Open details <kbd>o</kbd></button>}
              {blast ? <p className={s.blast} data-testid="blast"><b>Blast radius</b> {blast.sentence}. {blast.affected.size} related items outlined.</p>
                : <p className={s.hint}>Press <kbd>b</kbd> to outline what this affects.</p>}
              {impact && graph && <ImpactPath graph={graph} impact={impact} onPick={(id) => focusOn(id, "parent")} theme={theme} />}
            </>
          ) : (
            <p className={s.hint}>{graph ? <>Press <kbd>n</kbd> to jump to the worst problem, or click any mark. Arrows move between neighbours, <kbd>Enter</kbd> zooms in, <kbd>Esc</kbd> zooms out.{embedded && <> <kbd>Enter</kbd> on a pod or a click opens its details, <kbd>/</kbd> searches.</>}</> : null}</p>
          )}
          <div className={s.legend} aria-label="Legend">
            <h3 className={s.legendHead}>Shape says what it is</h3>
            <div className={s.legendRow}>{legendKinds.map((k) => <span key={k}><Swatch kind={k} status="ok" theme={theme} />{KIND_NAME[k] || k}</span>)}</div>
            <h3 className={s.legendHead}>Fill and mark say its state</h3>
            <div className={s.legendRow}>{(["ok", "warn", "pending", "failed", "succeeded", "unknown"] as Status[]).map((st) => <span key={st}><Swatch kind="Pod" status={st} theme={theme} />{STATUS_LABEL[st]}</span>)}</div>
          </div>
        </aside>
      </div>
      <div className={s.srOnly} role="tree" aria-label={`${name} items at this level`} aria-activedescendant={focus ? `lab-item-${focus}` : undefined}>
        {siblings.map((m, i) => <div key={m.id} id={`lab-item-${m.id}`} role="treeitem" aria-level={m.depth} aria-selected={m.id === focus}>{describe(m)}, {i + 1} of {siblings.length}</div>)}
      </div>
      <div id="lab-live" className={s.srOnly} aria-live="polite">{fm ? `${describe(fm)}. Zoom level ${level}. ${brokenCount} broken in cluster.` : ""}</div>
    </div>
  );
}
