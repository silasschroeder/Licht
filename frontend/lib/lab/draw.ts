// Canvas 2D painters for the lab form vocabulary (docs/ui-research.md section 1).
// Form encodes kind; fill, pattern and glyph encode status, so hue is never the only channel.
import type { Kind, Status } from "./graph";

export interface Theme {
  bg: string; card: string; border: string; borderStrong: string;
  text: string; text2: string; text3: string; focus: string;
  running: string; pending: string; failed: string; succeeded: string; unknown: string;
  sans: string; mono: string; dark: boolean;
}

export function readTheme(): Theme {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f;
  return {
    bg: v("--surface-bg", "#f8fafc"), card: v("--surface-card", "#fff"), border: v("--surface-border", "#e2e8f0"),
    borderStrong: v("--surface-border-strong", "#cbd5e1"), text: v("--text-primary", "#1e293b"), text2: v("--text-secondary", "#475569"),
    text3: v("--text-tertiary", "#94a3b8"), focus: v("--color-primary-500", "#1669e8"), running: v("--status-running", "#22c55e"),
    pending: v("--status-pending", "#f59e0b"), failed: v("--status-failed", "#ef4444"), succeeded: v("--status-succeeded", "#3b82f6"),
    unknown: v("--status-unknown", "#6b7280"), sans: v("--font-sans", "system-ui"), mono: v("--font-mono", "monospace"),
    dark: document.documentElement.getAttribute("data-theme") === "dark",
  };
}

export const statusColor = (t: Theme, s: Status) =>
  s === "ok" ? t.running : s === "warn" || s === "pending" ? t.pending : s === "failed" ? t.failed : s === "succeeded" ? t.succeeded : t.unknown;

export const STATUS_LABEL: Record<Status, string> = {
  ok: "Running", warn: "Not ready / restarting", pending: "Pending", failed: "Failed", succeeded: "Completed", unknown: "Unknown / no pods",
};

export const WORKLOAD_KINDS = new Set(["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"]);

// shapePath adds the outline of `kind` fitted into the box to the current path.
export function shapePath(ctx: CanvasRenderingContext2D, kind: Kind, x: number, y: number, w: number, h: number) {
  const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2;
  if (kind === "Service") {
    ctx.moveTo(cx + r, cy); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else if (kind === "Job" || kind === "CronJob") {
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy + r * 0.85); ctx.lineTo(cx - r, cy + r * 0.85); ctx.closePath();
  } else if (WORKLOAD_KINDS.has(kind)) {
    ctx.moveTo(cx + r, cy);
    for (let i = 1; i < 6; i++) ctx.lineTo(cx + r * Math.cos((i * Math.PI) / 3), cy + r * Math.sin((i * Math.PI) / 3));
    ctx.closePath();
  } else if (kind === "PVC" || kind === "PV") {
    const ry = Math.min(h * 0.18, w * 0.3);
    ctx.moveTo(x, y + ry); ctx.ellipse(cx, y + ry, w / 2, ry, 0, Math.PI, 0); ctx.lineTo(x + w, y + h - ry);
    ctx.ellipse(cx, y + h - ry, w / 2, ry, 0, 0, Math.PI); ctx.closePath();
  } else {
    ctx.rect(x, y, w, h);
  }
}

// kindDetail draws the inner mark that separates siblings of one form (StatefulSet bars, DaemonSet dot, CronJob tick, PVC cap).
export function kindDetail(ctx: CanvasRenderingContext2D, kind: Kind, x: number, y: number, w: number, h: number) {
  const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2;
  if (kind === "StatefulSet") { ctx.moveTo(cx - r * 0.45, cy - r * 0.2); ctx.lineTo(cx + r * 0.45, cy - r * 0.2); ctx.moveTo(cx - r * 0.45, cy + r * 0.2); ctx.lineTo(cx + r * 0.45, cy + r * 0.2); }
  else if (kind === "DaemonSet") { ctx.moveTo(cx + r * 0.2, cy); ctx.arc(cx, cy, r * 0.2, 0, Math.PI * 2); }
  else if (kind === "CronJob") { ctx.moveTo(cx, cy + r * 0.4); ctx.lineTo(cx, cy - r * 0.05); ctx.lineTo(cx + r * 0.3, cy + r * 0.15); }
  else if (kind === "PVC" || kind === "PV") { const ry = Math.min(h * 0.18, w * 0.3); ctx.moveTo(x + w, y + ry); ctx.ellipse(cx, y + ry, w / 2, ry, 0, 0, Math.PI); }
}

// glyphPath adds the status glyph (X, notch, check, ?) for a cell; only called when the cell is >= 8 screen px.
export function glyphPath(ctx: CanvasRenderingContext2D, s: Status, x: number, y: number, w: number, h: number) {
  const m = Math.min(w, h), p = m * 0.28;
  if (s === "failed") { ctx.moveTo(x + p, y + p); ctx.lineTo(x + w - p, y + h - p); ctx.moveTo(x + w - p, y + p); ctx.lineTo(x + p, y + h - p); }
  else if (s === "succeeded") { ctx.moveTo(x + p, y + h * 0.52); ctx.lineTo(x + w * 0.44, y + h - p); ctx.lineTo(x + w - p, y + p); }
}

const patterns = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasPattern>>();
// hatch returns a cached 45 deg diagonal-hatch pattern (pending); its size is fixed in screen px via setTransform.
export function hatch(ctx: CanvasRenderingContext2D, color: string, bg: string, scale: number): CanvasPattern {
  let m = patterns.get(ctx);
  if (!m) { m = new Map(); patterns.set(ctx, m); }
  const key = color + bg;
  let pat = m.get(key);
  if (!pat) {
    const c = document.createElement("canvas"); c.width = c.height = 6;
    const x = c.getContext("2d")!;
    x.fillStyle = bg; x.fillRect(0, 0, 6, 6);
    x.strokeStyle = color; x.lineWidth = 2;
    x.beginPath(); x.moveTo(-1, 7); x.lineTo(7, -1); x.moveTo(-1, 1); x.lineTo(1, -1); x.moveTo(5, 7); x.lineTo(7, 5); x.stroke();
    pat = ctx.createPattern(c, "repeat")!;
    m.set(key, pat);
  }
  pat.setTransform(new DOMMatrix().scale(1 / scale));
  return pat;
}

// paintLeaf fills a single shape with its status treatment (used for legend swatches and non-pod leaves).
export function paintLeaf(ctx: CanvasRenderingContext2D, t: Theme, kind: Kind, s: Status, x: number, y: number, w: number, h: number, px = 1) {
  const col = statusColor(t, s);
  ctx.beginPath(); shapePath(ctx, kind, x, y, w, h);
  ctx.lineWidth = 1.25 * px; ctx.setLineDash([]);
  if (s === "ok") { ctx.globalAlpha = 0.4; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = col; ctx.stroke(); }
  else if (s === "pending") { ctx.fillStyle = hatch(ctx, col, t.card, 1 / px); ctx.fill(); ctx.strokeStyle = col; ctx.stroke(); }
  else if (s === "failed" || s === "warn") { ctx.fillStyle = col; ctx.fill(); }
  else if (s === "succeeded") { ctx.strokeStyle = col; ctx.stroke(); }
  else { ctx.setLineDash([1.5 * px, 1.5 * px]); ctx.strokeStyle = col; ctx.stroke(); ctx.setLineDash([]); }
  ctx.strokeStyle = kind === "PV" ? t.card : s === "failed" || s === "warn" ? t.bg : col;
  if (kind === "PV" && s !== "failed") { ctx.globalAlpha = 0.9; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1; }
  ctx.beginPath(); kindDetail(ctx, kind, x, y, w, h); ctx.stroke();
  if (Math.min(w, h) / px >= 8) {
    ctx.beginPath(); glyphPath(ctx, s, x, y, w, h); ctx.strokeStyle = s === "failed" ? t.bg : col; ctx.lineWidth = 1.5 * px; ctx.stroke();
    if (s === "warn") notch(ctx, t, x, y, w, h);
    if (s === "unknown") qmark(ctx, t, x, y, w, h, px);
  }
}

export function notch(ctx: CanvasRenderingContext2D, t: Theme, x: number, y: number, w: number, h: number) {
  const n = Math.min(w, h) * 0.4;
  ctx.beginPath(); ctx.moveTo(x + w - n, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + n); ctx.closePath(); ctx.fillStyle = t.bg; ctx.fill();
}

export function qmark(ctx: CanvasRenderingContext2D, t: Theme, x: number, y: number, w: number, h: number, px: number) {
  ctx.fillStyle = t.unknown; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.min(w, h) * 0.7}px ${t.sans}`; ctx.fillText("?", x + w / 2, y + h / 2 + 0.5 * px);
}
