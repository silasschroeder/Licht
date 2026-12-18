// World-space layouts for the three /lab prototypes. Pure functions: Graph + size -> marks (+ links).
import { UNGROUPED, appId } from "./apps";
import { type Entity, type Graph, type Kind, type Status, isBroken, nodeId, nsId, worst } from "./graph";

export interface Mark {
  id: string; kind: Kind; x: number; y: number; w: number; h: number; status: Status;
  depth: 1 | 2 | 3; parent?: string; label?: string;
  container?: boolean; // drawn as an outline with a label header, not a filled leaf
  header?: number; // world height of the container's label header
  ref?: string; // entity id when it differs from the mark id (a badge drawn on more than one workload)
}
export interface Link { a: string; b: string; x1: number; y1: number; x2: number; y2: number; broken: boolean }
export interface Layout {
  marks: Mark[]; links: Link[]; width: number; height: number; fit: "all" | "width";
  levels?: [number, number]; // zoom (k / fit-k) where semantic level 2 and 3 start; default [2.5, 10]
  focusZoom?: number; // zoom (k / fit-k) used when jumping to an item whose parent is too wide to fit; default 4
}
export type LayoutFn = (g: Graph, w: number, h: number) => Layout;

interface Rect { x: number; y: number; w: number; h: number }

// squarify (Bruls, Huizing, van Wijk 2000): rows along the shorter side, keep the worst aspect ratio low.
// keepOrder lays items out in the given order (e.g. broken first) instead of by descending value.
export function squarify<T>(items: { value: number; item: T }[], box: Rect, keepOrder = false): (Rect & { item: T })[] {
  const out: (Rect & { item: T })[] = [];
  const sorted = items.filter((i) => i.value > 0);
  if (!keepOrder) sorted.sort((a, b) => b.value - a.value);
  const total = sorted.reduce((a, b) => a + b.value, 0);
  if (!total) return out;
  const scale = (box.w * box.h) / total;
  let { x, y, w, h } = box;
  let row: { a: number; item: T }[] = [];
  const worstRatio = (r: { a: number }[], side: number) => {
    const s = r.reduce((p, c) => p + c.a, 0);
    let max = 0;
    for (const c of r) max = Math.max(max, (side * side * c.a) / (s * s), (s * s) / (side * side * c.a));
    return max;
  };
  const flush = () => {
    const s = row.reduce((p, c) => p + c.a, 0);
    if (w >= h) { const cw = s / h; let cy = y; for (const c of row) { const ch = c.a / cw; out.push({ x, y: cy, w: cw, h: ch, item: c.item }); cy += ch; } x += cw; w -= cw; }
    else { const ch = s / w; let cx = x; for (const c of row) { const cw = c.a / ch; out.push({ x: cx, y, w: cw, h: ch, item: c.item }); cx += cw; } y += ch; h -= ch; }
    row = [];
  };
  for (const it of sorted) {
    const a = it.value * scale, side = Math.min(w, h);
    if (row.length && worstRatio([...row, { a }], side) > worstRatio(row, side)) flush();
    row.push({ a, item: it.item });
  }
  if (row.length) flush();
  return out;
}

// gridPack places n equal squares in a box, row-major; returns cell size and origin.
export function gridPack(n: number, box: Rect, maxCell = Infinity) {
  if (n === 0) return { cell: 0, cols: 0, at: () => ({ x: box.x, y: box.y }) };
  let cols = Math.max(1, Math.ceil(Math.sqrt((n * box.w) / Math.max(box.h, 1e-6))));
  let cell = Math.min(box.w / cols, box.h / Math.ceil(n / cols));
  // try one fewer column too; pick the bigger cell
  if (cols > 1) { const c2 = cols - 1, cell2 = Math.min(box.w / c2, box.h / Math.ceil(n / c2)); if (cell2 > cell) { cols = c2; cell = cell2; } }
  cell = Math.min(cell, maxCell);
  return { cell, cols, at: (i: number) => ({ x: box.x + (i % cols) * cell, y: box.y + Math.floor(i / cols) * cell }) };
}

const inset = (r: Rect, top: number, pad: number): Rect => ({ x: r.x + pad, y: r.y + top, w: Math.max(0, r.w - 2 * pad), h: Math.max(0, r.h - top - pad) });

function podCells(g: Graph, marks: Mark[], pods: string[], box: Rect, parent: string, depth: 2 | 3, maxCell = Infinity) {
  const { cell, at } = gridPack(pods.length, box, maxCell);
  const gap = cell * 0.18;
  pods.forEach((pid, i) => {
    const p = at(i);
    const e = g.entities.get(pid)!;
    marks.push({ id: pid, kind: "Pod", x: p.x + gap / 2, y: p.y + gap / 2, w: cell - gap, h: cell - gap, status: e.status, depth, parent, label: e.name });
  });
}

const nsStatus = (g: Graph, ns: string): Status => {
  let s: Status = "ok";
  for (const w of g.nsWorkloads.get(ns) || []) s = worst(s, g.entities.get(w)!.status);
  return s === "pending" ? "warn" : s;
};

// One workload box (header, service/PVC badges, pod cells) inside `wr`. Shared by the namespace treemap and the apps map.
function workloadBlock(g: Graph, marks: Mark[], seen: Set<string>, wr: Rect & { item: string }, parent: string, pad: number, label: (e: Entity) => string) {
  const wid = wr.item, e = g.entities.get(wid)!, h2 = Math.min(10, Math.max(1.5, Math.min(wr.w, wr.h) * 0.12));
  const box = { x: wr.x + pad * 0.5, y: wr.y + pad * 0.5, w: wr.w - pad, h: wr.h - pad };
  marks.push({ id: wid, kind: e.kind, ...box, status: e.status, depth: 2, parent, label: label(e), container: true, header: h2 });
  // service + PVC badges sit in the workload header, right-aligned
  const badges = [...(g.workloadServices.get(wid) || [])];
  const pvcs = new Set<string>();
  for (const p of g.workloadPods.get(wid) || []) for (const c of g.podPvcs.get(p) || []) pvcs.add(c);
  badges.push(...[...pvcs].slice(0, 4));
  badges.forEach((b, i) => {
    const be = g.entities.get(b); if (!be) return;
    const s = h2 * 0.8;
    // first copy keeps the entity id (focus, blast outline, n); later copies get a unique id + ref
    const id = seen.has(b) ? `${b}@${wid}` : b;
    seen.add(b);
    marks.push({ id, ref: id === b ? undefined : b, kind: be.kind, x: box.x + box.w - (i + 1) * (s * 1.3), y: box.y + h2 * 0.1, w: s, h: s, status: be.status, depth: 3, parent: wid });
  });
  podCells(g, marks, g.workloadPods.get(wid) || [], inset(box, h2, h2 * 0.2), wid, 3);
}

// P1: Namespace -> Workload -> Pod, squarified by pod count.
export const treemapLayout: LayoutFn = (g, W, H) => {
  const marks: Mark[] = [];
  const seen = new Set<string>();
  const nss = [...g.nsWorkloads.keys()];
  const podCount = (wid: string) => g.workloadPods.get(wid)?.length || 0;
  const nsW = (ns: string) => (g.nsWorkloads.get(ns) || []).reduce((a, w) => a + podCount(w) + 1, 0);
  const total = nss.reduce((a, ns) => a + nsW(ns), 0);
  const brokenIn = new Map<string, number>();
  for (const id of g.broken) { const ns = g.entities.get(id)?.ns; if (ns) brokenIn.set(ns, (brokenIn.get(ns) || 0) + 1); }
  // area = pod count, but every namespace keeps >= 1.5% so a 3-pod namespace is still a clickable, labelled region.
  // Namespaces with problems come first (top-left) and keep >= 6%, so failures are never a sliver at the far edge.
  const items = nss.map((ns) => ({ value: Math.max(nsW(ns), total * (brokenIn.has(ns) ? 0.06 : 0.015)), item: ns }))
    .sort((a, b) => (brokenIn.get(b.item) || 0) - (brokenIn.get(a.item) || 0) || b.value - a.value);
  for (const r of squarify(items, { x: 0, y: 0, w: W, h: H }, true)) {
    const ns = r.item, hdr = Math.min(16, Math.max(3, Math.min(r.w, r.h) * 0.08)), pad = hdr * 0.3;
    const nb = brokenIn.get(ns);
    marks.push({ id: nsId(ns), kind: "ns", ...r, status: nsStatus(g, ns), depth: 1, label: nb ? `${ns}  (${nb} broken)` : ns, container: true, header: hdr });
    const wls = g.nsWorkloads.get(ns) || [];
    for (const wr of squarify(wls.map((w) => ({ value: podCount(w) + 1, item: w })), inset(r, hdr, pad))) {
      workloadBlock(g, marks, seen, wr, nsId(ns), pad, (e) => `${e.name} ${e.workload!.kind === "Pod" ? "" : `${e.workload!.ready}/${e.workload!.desired}`}`);
    }
  }
  return { marks, links: [], width: W, height: H, fit: "all" };
};

// P1b: Application -> Workload -> Pod. Apps cross namespaces (part-of > instance > Helm release), so the
// workload label carries its namespace. LabView memoises the layout per graph and size (the graph is rebuilt at most once a second).
export const appsLayout: LayoutFn = (g, W, H) => {
  const marks: Mark[] = [];
  const seen = new Set<string>();
  const podCount = (wid: string) => g.workloadPods.get(wid)?.length || 0;
  const appW = (a: string) => (g.appWorkloads.get(a) || []).reduce((n, w) => n + podCount(w) + 1, 0);
  const total = [...g.appWorkloads.keys()].reduce((n, a) => n + appW(a), 0);
  const brokenIn = new Map<string, number>();
  for (const id of g.broken) {
    const e = g.entities.get(id);
    if (e?.workload || e?.kind === "Pod") { const a = (e.kind === "Pod" ? g.entities.get(g.podWorkload.get(id)!)?.workload?.app : e.workload!.app) || UNGROUPED; brokenIn.set(a, (brokenIn.get(a) || 0) + 1); }
  }
  // same area rules as the namespace treemap: pod count, >= 1.5% floor, broken apps first with a 6% floor; (ungrouped) sorts last
  const items = [...g.appWorkloads.keys()].map((a) => ({ value: Math.max(appW(a), total * (brokenIn.has(a) ? 0.06 : 0.015)), item: a }))
    .sort((a, b) => (brokenIn.get(b.item) || 0) - (brokenIn.get(a.item) || 0) || Number(a.item === UNGROUPED) - Number(b.item === UNGROUPED) || b.value - a.value);
  for (const r of squarify(items, { x: 0, y: 0, w: W, h: H }, true)) {
    const app = r.item, aid = appId(app), hdr = Math.min(16, Math.max(3, Math.min(r.w, r.h) * 0.08)), pad = hdr * 0.3;
    const wls = g.appWorkloads.get(app) || [];
    const nsCount = new Set(wls.map((w) => g.entities.get(w)!.ns)).size, nb = brokenIn.get(app);
    marks.push({ id: aid, kind: "app", ...r, status: g.entities.get(aid)!.status, depth: 1, label: `${app}  (${nsCount} ns${nb ? `, ${nb} broken` : ""})`, container: true, header: hdr });
    for (const wr of squarify(wls.map((w) => ({ value: podCount(w) + 1, item: w })), inset(r, hdr, pad)))
      workloadBlock(g, marks, seen, wr, aid, pad, (e) => `${e.ns}/${e.name} ${e.workload!.kind === "Pod" ? "" : `${e.workload!.ready}/${e.workload!.desired}`}`);
  }
  return { marks, links: [], width: W, height: H, fit: "all" };
};

// P2: one rack per node (small multiples), pods grouped by namespace inside.
export const racksLayout: LayoutFn = (g, W, H) => {
  const marks: Mark[] = [];
  // racks with problems first (then by name), so a broken node or pod is in the top-left at fleet zoom
  const hasBroken = (rid: string) => isBroken(g.entities.get(rid)?.status || "ok") || (g.nodePods.get(rid) || []).some((p) => isBroken(g.entities.get(p)!.status));
  const racks = g.topo.nodes.map((n) => nodeId(n.name)).sort((a, b) => Number(hasBroken(b)) - Number(hasBroken(a)) || a.localeCompare(b));
  if (g.nodePods.has(nodeId(""))) racks.unshift(nodeId(""));
  const RW = 120, RH = 80, GAP = 10;
  const cols = Math.max(1, Math.round(Math.sqrt((racks.length * (W / H) * RH) / RW)));
  racks.forEach((rid, i) => {
    const x = (i % cols) * (RW + GAP), y = Math.floor(i / cols) * (RH + GAP);
    const e = g.entities.get(rid);
    const pods = [...(g.nodePods.get(rid) || [])].sort();
    const status: Status = e ? e.status : "pending";
    const nb = pods.filter((p) => isBroken(g.entities.get(p)!.status)).length;
    // the count leads the label so it survives truncation at fleet zoom
    const name = e ? e.name : "Unscheduled";
    marks.push({ id: rid, kind: "node", x, y, w: RW, h: RH, status: status === "ok" && nb ? "warn" : status, depth: 1, label: nb ? `${nb} broken: ${name}` : name, container: true, header: 12 });
    podCells(g, marks, pods, { x: x + 4, y: y + 15, w: RW - 8, h: RH - 19 }, rid, 2, 10);
  });
  const rows = Math.ceil(racks.length / cols);
  return { marks, links: [], width: cols * (RW + GAP) - GAP, height: rows * (RH + GAP) - GAP, fit: "all" };
};

// P3: Service -> Workload -> Pods -> PVC -> PV columns, one band per namespace, broken bands first.
export const flowLayout: LayoutFn = (g) => {
  const marks: Mark[] = [], links: Link[] = [];
  const COL = { svc: 0, wl: 240, pods: 500, pvc: 880, pv: 1100 }, ITEM = 14, ROW = 20, CELL = 6, PODW = 300, BAND_HDR = 22, BAND_GAP = 14;
  const nss = [...g.nsWorkloads.keys()].sort((a, b) => {
    const ba = isBroken(nsStatus(g, a)) ? 0 : 1, bb = isBroken(nsStatus(g, b)) ? 0 : 1;
    return ba - bb || a.localeCompare(b);
  });
  let y = 0;
  const pos = new Map<string, Mark>();
  for (const ns of nss) {
    const top = y, band: Mark = { id: nsId(ns), kind: "ns", x: -12, y: top, w: COL.pv + 180, h: 0, status: nsStatus(g, ns), depth: 1, label: ns, container: true, header: BAND_HDR };
    marks.push(band);
    let wy = top + BAND_HDR, sy = wy, cy = wy;
    for (const wid of g.nsWorkloads.get(ns) || []) {
      const e = g.entities.get(wid)!, pods = g.workloadPods.get(wid) || [];
      const perRow = Math.floor(PODW / CELL), rowsN = Math.max(1, Math.ceil(pods.length / perRow));
      const h = Math.max(ROW, rowsN * CELL + 6);
      const w = e.workload!;
      const wm: Mark = { id: wid, kind: e.kind === "Pod" ? "Pod" : e.kind, x: COL.wl, y: wy + (ROW - ITEM) / 2, w: ITEM, h: ITEM, status: e.status, depth: 2, parent: band.id, label: `${e.name}  ${w.kind === "Pod" ? `${pods.length} pods` : `${w.ready}/${w.desired}`}` };
      marks.push(wm); pos.set(wid, wm);
      pods.forEach((pid, i) => {
        const pe = g.entities.get(pid)!;
        marks.push({ id: pid, kind: "Pod", x: COL.pods + (i % perRow) * CELL + 0.6, y: wy + 3 + Math.floor(i / perRow) * CELL + 0.6, w: CELL - 1.2, h: CELL - 1.2, status: pe.status, depth: 3, parent: wid, label: pe.name });
      });
      if (pods.length) links.push({ a: wid, b: wid, x1: COL.wl + ITEM + 150, y1: wm.y + ITEM / 2, x2: COL.pods - 4, y2: wm.y + ITEM / 2, broken: isBroken(e.status) });
      // services: stacked in their column, as close to their workload row as the stack allows (barycentre-lite)
      for (const sid of g.workloadServices.get(wid) || []) {
        let sm = pos.get(sid);
        if (!sm) {
          const se = g.entities.get(sid)!;
          sy = Math.max(sy, wy);
          sm = { id: sid, kind: "Service", x: COL.svc, y: sy + (ROW - ITEM) / 2, w: ITEM, h: ITEM, status: se.status, depth: 2, parent: band.id, label: se.name };
          marks.push(sm); pos.set(sid, sm); sy += ROW;
        }
        links.push({ a: sid, b: wid, x1: sm.x + ITEM + 150, y1: sm.y + ITEM / 2, x2: wm.x - 4, y2: wm.y + ITEM / 2, broken: isBroken(sm.status) || isBroken(e.status) });
      }
      const pvcs = new Set<string>();
      for (const p of pods) for (const c of g.podPvcs.get(p) || []) pvcs.add(c);
      for (const cid of pvcs) {
        const ce = g.entities.get(cid); if (!ce || pos.has(cid)) continue;
        cy = Math.max(cy, wy);
        const cm: Mark = { id: cid, kind: "PVC", x: COL.pvc, y: cy + (ROW - ITEM) / 2, w: ITEM, h: ITEM, status: ce.status, depth: 2, parent: band.id, label: ce.name };
        marks.push(cm); pos.set(cid, cm);
        links.push({ a: wid, b: cid, x1: COL.pods + PODW + 4, y1: wm.y + ITEM / 2, x2: cm.x - 4, y2: cm.y + ITEM / 2, broken: isBroken(ce.status) });
        const pv = g.pvcPv.get(cid), pve = pv && g.entities.get(pv);
        if (pve) {
          const vm: Mark = { id: pv!, kind: "PV", x: COL.pv, y: cm.y, w: ITEM, h: ITEM, status: pve.status, depth: 2, parent: band.id, label: pve.name };
          marks.push(vm); pos.set(pv!, vm);
          links.push({ a: cid, b: pv!, x1: cm.x + ITEM + 150, y1: cm.y + ITEM / 2, x2: vm.x - 4, y2: vm.y + ITEM / 2, broken: isBroken(pve.status) });
        }
        cy += ROW;
      }
      wy += h;
    }
    // services that select nothing in this band still get a row (they are "no pods" problems)
    for (const s of g.topo.services) {
      const sid = `svc/${s.ns}/${s.name}`;
      if (s.ns !== ns || pos.has(sid)) continue;
      const se = g.entities.get(sid)!;
      const sm: Mark = { id: sid, kind: "Service", x: COL.svc, y: sy + (ROW - ITEM) / 2, w: ITEM, h: ITEM, status: se.status, depth: 2, parent: band.id, label: se.name };
      marks.push(sm); pos.set(sid, sm); sy += ROW;
    }
    y = Math.max(wy, sy, cy) + 6;
    band.h = y - top;
    y += BAND_GAP;
  }
  // the flow is wide: level 2 must still show service, workload and pod columns side by side
  return { marks, links, width: COL.pv + 180, height: y, fit: "width", levels: [1.2, 4], focusZoom: 1.25 };
};
