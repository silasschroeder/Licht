---
name: licht-ui-lab
description: Build or change a /lab cluster-map prototype (Canvas 2D, real kind data or ?synthetic=10000), take light+dark Playwright screenshots into docs/ui/, record frame times and fill the rubric in docs/ui-research.md. Use for any structural-view UI research before it touches the main app.
---
# licht-ui-lab

Prototypes live under `/lab` only. Do not import them into the main app. Read `docs/ui-research.md` sections 1 (form vocabulary) and 4 (rubric) first.

## 1. Create a prototype
1. Write a layout in `frontend/lib/lab/layouts.ts`: `export const fooLayout: LayoutFn = (g, w, h) => ({ marks, links, width, height, fit: "all" })`.
   - One `Mark` per thing, with `kind` (`ns`, `node`, `Deployment`, `StatefulSet`, `DaemonSet`, `Job`, `Pod`, `Service`, `PVC`, `PV`), `depth` 1-3 and `parent` (keyboard and zoom follow these).
   - Containers set `container: true` and `header`. Leaves are painted by kind (`lib/lab/draw.ts#shapePath`), so the form comes for free.
   - Put broken items first or top-left (`g.broken` is ordered by `deriveProblems` severity).
   - Optional `levels: [l2, l3]` and `focusZoom` if the layout is wide (see `flowLayout`).
2. Add the page `frontend/app/lab/foo/page.tsx` (copy `app/lab/racks/page.tsx`), then add it to `PROTOS` in `components/lab/LabView.tsx`, `app/lab/page.tsx` and `frontend/e2e/lab.spec.ts`.
3. Colours come only from `styles/tokens.css` via `readTheme()`. Never encode status by hue alone: use fill, hatch, outline, glyph or dash (section 1 table).
4. `cd frontend && npx tsc --noEmit && npx vitest run lib/lab`

## 2. Load real data
1. Check the cluster: `kubectl --context kind-licht-dev get nodes --no-headers | wc -l` (101 when scaled).
2. Seed the known faults: `kubectl --context kind-licht-dev apply -f scripts/lab-broken.yaml`.
3. Scaling to 100 nodes / 10k pods affects every agent on the shared cluster. Coordinate and use the `licht-kind-env` skill (`make kind-scale`). Otherwise use `?synthetic=10000` for perf numbers and say so.
4. Look at it: `make run`, then open `http://localhost:8080/lab/foo` (append `?synthetic=10000` for the generator).

## 3. Screenshots and frame times
```
cd frontend && npm run build
LAB_RECORD=1 E2E_PORT=18082 npx playwright test e2e/lab.spec.ts --reporter=line
```
- This writes `docs/ui/<proto>-light.png`, `<proto>-dark.png`, `<proto>-zoomed.png` (after `n`), plus the colour-blind shots (`*-deuteranopia|protanopia|achromatopsia.png`).
- It merges `lab_<proto>_*` and `lab_<proto>_synth10k_*` (fps, draw_p95_ms, marks, first_render_ms, find_broken_ms) into `perf/lab-metrics.json` (tracked, only written with LAB_RECORD=1). Never edit `perf/budgets.json`.
- Without `LAB_RECORD=1` (as in `make verify`) the spec only asserts: it renders, Tab reaches the map, `n` focuses a broken item, and draw p95 is under 16 ms.
- Open every PNG and check it: labels must not collide, the broken item must be visible, and dark mode must be readable.

## 4. Fill the rubric
In `docs/ui-research.md` section 4, add or refresh a row in the measured table and the score table. Score each column 1-5:
- Find broken <10s: from the zoomed shot plus `find_broken_ms`. Is the fault visible at zoom 1, and does `n` land on it with its impact shown?
- 60fps: draw p95 under 16 ms = 5, under 33 ms = 3, over 100 ms = 1. Use the synthetic 10k number.
- Readable at 3 zooms: check zoom 1, 2 and 3 (Enter twice on a namespace).
- Colour-blind safe: all 6 states must be distinguishable in the emulated shots.
- Keyboard: Tab, arrows, Enter, Esc, `n`, `b` all work without a mouse.

Write notes that say why a score is not a 5. Update the recommendation paragraph if the ranking changes.

## 5. Gate and ship
Run `E2E_PORT=18082 make verify` (licht-verify skill). It must print `VERIFY PASS`. Then make a small conventional commit and `git push origin agent/<branch>`.
