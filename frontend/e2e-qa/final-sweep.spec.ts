import { test, expect, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// Post-merge regression sweep. Needs a running Licht server (QA_RW, default http://localhost:18191).
// Run: QA_RW=http://localhost:18191 npx playwright test -c playwright.qa.config.ts final-sweep
// DOCS=1 additionally writes the 4 representative screenshots into ../docs/ui/.

const VIEWS: [string, string][] = [
  ["home", "Home"], ["health", "Health"], ["events", "Events"], ["ops", "AI Ops"], ["lint", "Lint"],
  ["namespaces", "Namespaces"], ["nodes", "Nodes"], ["pods", "Pods"], ["deployments", "Deployments"],
  ["services", "Services"], ["replicaSets", "ReplicaSets"], ["statefulSets", "StatefulSets"],
  ["daemonSets", "DaemonSets"], ["jobs", "Jobs"], ["cronJobs", "CronJobs"], ["configMaps", "ConfigMaps"],
  ["secrets", "Secrets"], ["ingresses", "Ingresses"], ["pvcs", "PVCs"], ["pvs", "PVs"],
  ["storageClasses", "StorageClasses"], ["hpas", "HPAs"], ["serviceAccounts", "ServiceAccounts"],
  ["roles", "Roles"], ["clusterRoles", "ClusterRoles"], ["roleBindings", "RoleBindings"],
  ["clusterRoleBindings", "ClusterRoleBindings"], ["helm", "Helm Releases"], ["crd-widget", "Widget"],
];
const LABS = ["/lab", "/lab/treemap", "/lab/racks", "/lab/flow"];
const DOC_VIEWS = new Set(["home", "lint", "ops", "pods"]);
const DOC_NAME: Record<string, string> = { home: "cluster-map", lint: "lint", ops: "ops", pods: "pods" };
const shotDir = path.join(__dirname, "..", "test-results");
const docDir = path.join(__dirname, "..", "..", "docs", "ui");

type Findings = { view: string; theme: string; kind: string; detail: string }[];
const findings: Findings = [];

function watch(page: Page, view: string, theme: string) {
  const add = (kind: string, detail: string) => findings.push({ view, theme, kind, detail });
  page.on("console", (m) => { if (m.type() === "error") add("console", m.text().slice(0, 300)); });
  page.on("pageerror", (e) => add("pageerror", e.message.slice(0, 300)));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api") && r.status() >= 400) add("http", `${r.status()} ${r.request().method()} ${u.pathname}`);
  });
  page.on("requestfailed", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api") && !/ERR_ABORTED/.test(r.failure()?.errorText || "")) add("reqfailed", `${u.pathname} ${r.failure()?.errorText}`);
  });
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => localStorage.setItem("licht-theme", t), theme);
}

async function gotoView(page: Page, label: string) {
  const nav = page.locator("nav[aria-label='Navigation']");
  const item = nav.locator("button", { has: page.getByText(label, { exact: true }) }).first();
  if (!(await item.isVisible().catch(() => false))) {
    // expand any collapsed groups / custom-resource sections
    for (const h of await nav.locator("button[aria-expanded='false']").all()) await h.click().catch(() => {});
  }
  if (!(await item.isVisible().catch(() => false))) {
    for (const h of await nav.locator("button[aria-expanded='false']").all()) await h.click().catch(() => {});
  }
  await item.click();
}

// WCAG contrast of text vs effective background for visible DOM text
async function lowContrast(page: Page) {
  return page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = (c: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const bgOf = (el: Element): any => { let e: Element | null = el; let acc = { r: 255, g: 255, b: 255 }; const layers: any[] = []; while (e) { if (getComputedStyle(e).backgroundImage !== 'none') return null; const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } e = e.parentElement; } for (const l of layers.reverse()) acc = { r: acc.r * (1 - l.a) + l.r * l.a, g: acc.g * (1 - l.a) + l.g * l.a, b: acc.b * (1 - l.a) + l.b * l.a }; return acc; };
    const out: string[] = []; const seen = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const t = (n.textContent || "").trim(); if (t.length < 2) continue;
      const el = n.parentElement!; const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) continue;
      const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
      if (el.closest("canvas,script,style")) continue;
      const fg = parse(cs.color); if (!fg) continue;
      const bg = bgOf(el); if (!bg) continue; // gradient/image background: cannot compute
      const fgm = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
      const L1 = lum(fgm), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      if (ratio < 3) { const k = `${el.tagName}.${(el.className + "").slice(0, 30)}|${t.slice(0, 30)}`; if (!seen.has(k)) { seen.add(k); out.push(`${ratio.toFixed(2)} ${cs.color} on rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}) "${t.slice(0, 40)}" <${el.tagName.toLowerCase()} class="${(el.className + "").slice(0, 40)}">`); } }
    }
    return out.slice(0, 12);
  });
}

test.afterAll(() => {
  fs.mkdirSync(shotDir, { recursive: true });
  fs.writeFileSync(path.join(shotDir, "final-sweep-findings.json"), JSON.stringify(findings, null, 2));
  // eslint-disable-next-line no-console
  console.log("FINDINGS " + JSON.stringify(findings, null, 1));
});

for (const theme of ["light", "dark"] as const) {
  test(`all rail views, ${theme}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, theme);
    let cur = "boot";
    watch(page, "*", theme);
    page.on("console", () => {}); // placeholder so per-view tag below stays simple
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.getByText("Home", { exact: true }).first()).toBeVisible();
    for (const [key, label] of VIEWS) {
      cur = key;
      const before = findings.length;
      await gotoView(page, label).catch((e) => findings.push({ view: key, theme, kind: "nav", detail: String(e).slice(0, 200) }));
      await page.waitForTimeout(1800);
      for (let i = before; i < findings.length; i++) if (findings[i].view === "*") findings[i].view = key;
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      {
        const lc = await lowContrast(page);
        for (const d of lc) findings.push({ view: key, theme, kind: "contrast", detail: d });
      }
      await page.screenshot({ path: path.join(shotDir, `final-${key}-${theme}.png`) });
      if (DOC_VIEWS.has(key) && process.env.DOCS) await page.screenshot({ path: path.join(docDir, `final-${DOC_NAME[key]}-${theme}.png`) });
    }
  });

  test(`lab pages, ${theme}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, theme);
    for (const p of LABS) {
      watch(page, p, theme);
    }
    for (const p of LABS) {
      await page.goto(p);
      await page.waitForTimeout(2500);
      for (const d of await lowContrast(page)) findings.push({ view: p, theme, kind: "contrast", detail: d });
      await page.screenshot({ path: path.join(shotDir, `final-${p.replace(/\//g, "_")}-${theme}.png`) });
    }
  });
}

test("keyboard: Tab reaches rail and main; Cmd+K opens palette", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, "dark");
  watch(page, "keyboard", "dark");
  await page.goto("/");
  await expect(page.getByText("Home", { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  let inRail = false, inMain = false;
  const seq: string[] = [];
  for (let i = 0; i < 90 && !(inRail && inMain); i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return { rail: !!a?.closest("nav[aria-label='Navigation']"), main: !!a?.closest("main,[role=main],#main"), t: `${a?.tagName}:${(a?.getAttribute("aria-label") || a?.textContent || "").trim().slice(0, 20)}` }; });
    seq.push(info.t); if (info.rail) inRail = true; if (info.main) inMain = true;
  }
  expect(inRail, "Tab reaches rail: " + seq.join(" > ")).toBe(true);
  expect(inMain, "Tab reaches main content: " + seq.join(" > ")).toBe(true);
  // focus visible?
  const outline = await page.evaluate(() => { const a = document.activeElement as HTMLElement; const cs = getComputedStyle(a); return `${cs.outlineStyle} ${cs.outlineWidth} ${cs.boxShadow}`; });
  console.log("focus ring on main element:", outline);
  await page.keyboard.press("Meta+k");
  await expect(page.getByRole("textbox", { name: "Search resources" })).toBeVisible();
  await page.screenshot({ path: path.join(shotDir, "final-palette-dark.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Search resources" })).toBeHidden();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("textbox", { name: "Search resources" })).toBeVisible();
});
