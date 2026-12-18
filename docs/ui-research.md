# UI research: structural cluster views

Status: three `/lab` prototypes built and scored (section 4, B-009); not integrated into the main app. As built, data comes from one `GET /api/topology` snapshot (`go/handlers/topology.go`, client in `frontend/lib/lab/topology.ts`, which also holds the `?synthetic=N` generator), the graph and blast radius live in `lib/lab/graph.ts`, layouts in `lib/lab/layouts.ts`, drawing in `lib/lab/draw.ts` and the shared shell in `components/lab/LabView.tsx`. The `app/lab/_lib/*` paths in section 3 were the plan, not the result. How to add a prototype: `.claude/skills/licht-ui-lab/SKILL.md`.

## 0. Problem and goal

Today the dashboard draws cluster structure in four places, and none of them shows what each thing is:

| Component | What it draws | Why it falls short |
|---|---|---|
| `components/NamespaceCanvas` (`NamespaceCard`, `PodSquare`, `StatusRing`) | A card grid with one card per namespace and identical pod squares inside | Every pod looks the same whether it belongs to a Deployment, a StatefulSet or a Job. There are no nodes, services or volumes, and cards are sized by layout rather than by weight. It is built from DOM nodes plus framer-motion, so it will not scale to 10k pods. |
| `ResourceExplorer/GridView/ResourceGrid` | A uniform tile grid for each resource type | It is a flat list laid out as tiles and shows no containment. |
| `ResourceExplorer/TopologyView` (`TopologyCanvas`, `useForceLayout`, `usePanZoom`) | A force-directed node-link graph | Edges are guessed from name prefixes (`pod.name.startsWith(dep.name + "-")`; services match on `pod.name.split("-")[0]`), so they are often wrong. A force layout has no stable positions (every reload looks different) and turns into a hairball past a few hundred nodes. |
| `HealthView` + `lib/health.ts` | KPI tiles, a problem list and top-N tables | This view gets severity right (`deriveProblems`), but it has no spatial context, so you cannot see what a broken thing sits next to or what it affects. |

**Goal:** a view where an element's form tells you its kind (node, namespace, workload, pod, service, volume), its neighbours stay visible for context, and a user can answer *"what is broken and what does it affect?"* in under 10 seconds.

### Data reality check (important for builders)

- The list endpoints (`/api/pods`, `/api/deployments`, `/api/services`, ...) return **flattened summaries without labels, selectors or ownerReferences** (see `go/handlers/fetchers.go`). You cannot build correct structure from them alone.
- `/api/watch/stream` (`go/handlers/watch_multi.go`) sends a `SYNC` event carrying the **full Kubernetes object** for Pods, Services, Deployments, ReplicaSets, StatefulSets, DaemonSets, Jobs, CronJobs, Nodes and Namespaces, then `ADDED/MODIFIED/DELETED`. It is the structural source of truth:
  - pod -> node: `pod.spec.nodeName`
  - pod -> ReplicaSet/StatefulSet/DaemonSet/Job: `pod.metadata.ownerReferences[controller=true]`; ReplicaSet -> Deployment uses the same field on the RS
  - service -> pods: `service.spec.selector` matched against `pod.metadata.labels`. A Service with no selector has no pods.
  - pod -> PVC: `pod.spec.volumes[].persistentVolumeClaim.claimName`
  - PVC -> PV: `/api/persistentvolumeclaims` field `volume` (PVCs and PVs are not in the stream; fetch them once and poll)
  - node health: `/api/nodes` + `/api/health/nodes`
- Severity: reuse `deriveProblems()` from `frontend/lib/health.ts` so the lab and HealthView agree on what "broken" means.
- **Risk:** at 10k pods the SYNC burst of full pod JSON is about 5-10 KB each, so 50-100 MB over SSE. That is acceptable in the lab. Before any production view, the backend needs a slim projection (name, ns, uid, phase, ready, restarts, nodeName, owner, labels, pvc names).
- For the perf rubric, each prototype also accepts `?synthetic=N` and uses a shared seeded generator (`app/lab/_lib/synthetic.ts`) producing 100 nodes, 40 namespaces, about 800 workloads, 10k pods, 300 services and 500 PVCs, with about 2% of pods in a failed state.

### Token reuse (dark mode mandatory)

Canvas cannot read CSS variables directly. On mount, and whenever `<html data-theme>` changes (MutationObserver), each prototype reads `getComputedStyle(document.documentElement)` for:
`--surface-bg`, `--surface-card`, `--surface-border`, `--surface-border-strong`, `--text-primary/secondary/tertiary`, `--color-primary-500` (focus/selection), `--status-running/pending/failed/succeeded/unknown`, and `--font-sans` / `--font-mono` for labels. Spacing and radii come from `--space-*` and `--radius-sm`. Tokens already exist for both themes in `styles/tokens.css`, and **no new global tokens** are needed for the lab.

Colour principle: **healthy is quiet, broken is loud.** Healthy pods are drawn at low contrast (`--status-running` at about 35% alpha on `--surface-card`) so that failures (full-alpha `--status-failed` plus a glyph) pop out pre-attentively. The current tokens include a red/green pair, which deuteranopes confuse, so **hue is never the only channel** (WCAG 1.4.1). Every status also gets a shape or pattern from the table below, and every mark meets 3:1 non-text contrast against its background (WCAG 1.4.11).

## 1. Shared form vocabulary (all three prototypes)

Form encodes **kind**. Fill, pattern and glyph encode **status**.

| Kind | Form | Notes |
|---|---|---|
| Node | Wide rounded rectangle "rack" with a 4 px header bar; header shows name, roles, CPU/mem bars | A node is a physical container. |
| Namespace | Region with a **dashed** 1 px `--surface-border-strong` outline and a label tab at top-left | A namespace is a logical container, so its outline is dashed where a node's is solid. |
| Deployment | **Hexagon** (or a hexagon badge on a group) | |
| StatefulSet | Hexagon with **2 horizontal bars** inside | Ordered and stateful. |
| DaemonSet | Hexagon with a **centre dot** | Runs one pod per node. |
| Job / CronJob | **Triangle** (CronJob: triangle with a clock tick) | Run to completion. |
| Pod | **Square** cell | The atomic unit. |
| Service | **Circle** (ring) | |
| PVC | **Cylinder** outline (rounded rect with an elliptical cap) | |
| PV | Filled cylinder | |

| Status | Fill | Glyph or pattern | Colour token |
|---|---|---|---|
| Running / ready | Solid, low alpha | none | `--status-running` |
| Running but not ready / restarts >= 3 | Solid | **"!" notch** cut into the top-right corner | `--status-pending` |
| Pending / ContainerCreating | **Diagonal hatch** (45 deg, 2 px) | | `--status-pending` |
| Failed / CrashLoopBackOff / ImagePullBackOff / Error | Solid, full alpha, plus a 1 px `--surface-bg` gap ring | **X** | `--status-failed` |
| Succeeded / Completed | Outline only | **check** at zooms where it fits, otherwise outline only | `--status-succeeded` |
| Unknown / node NotReady | **Dotted** outline | **?** | `--status-unknown` |
| Affected by a broken dependency (blast radius) | Unchanged fill | Pulsing 2 px `--status-failed` outline; static under `prefers-reduced-motion` | |

Glyphs are drawn only when a cell is at least 8 px. Below that, fill-vs-hatch-vs-outline still separates all five states without hue, and failures are additionally drawn **1 px larger** than their neighbours.

## 2. Techniques surveyed

Columns: **k8s fit** asks whether the technique shows the four structures we care about (node->pod, namespace->workload->pod, service->pod, pvc->pv). **Scale** is for 100 nodes / 10k pods.

| Technique | What it is | Source | Good at | Bad at | k8s fit | Scale | Accessibility |
|---|---|---|---|---|---|---|---|
| **Semantic zoom** | Zooming changes *what* is drawn (representation), not just its size | Perlin & Fox, "Pad: An Alternative Approach to the Computer Interface", SIGGRAPH 1993, https://doi.org/10.1145/166117.166125 ; Shneiderman, "The Eyes Have It" 1996, https://www.cs.umd.edu/~ben/papers/Shneiderman1996eyes.pdf | Overview first, details on demand. Each level shows only what is legible. | Users lose their place without animated transitions and a breadcrumb | A meta-technique that applies to everything. Cluster -> namespace/node -> workload -> pod is a natural four-level ladder. | Excellent: you draw only the current level's detail | Zoom levels map to discrete keyboard steps (Enter / Esc), which is better for a11y than continuous zoom |
| **Focus+context / fisheye** | Magnify the focus region and compress, but keep, the surroundings | Furnas, "Generalized Fisheye Views", CHI 1986, https://doi.org/10.1145/22627.22342 ; Sarkar & Brown, "Graphical Fisheye Views of Graphs", CHI 1992, https://doi.org/10.1145/142750.142763 | Keeping neighbours visible while drilling in, which is exactly our requirement | Distortion breaks size comparisons, and continuous distortion is disorienting | Good for grid and treemap layouts: give the focused namespace 60% of the area and squeeze the others into strips | Cheap: recompute the layout with weights, O(n) | Distortion is hard for low-vision users. Use **discrete** weight steps, not a lens following the mouse. |
| **Treemap (nested, squarified)** | Recursive rectangles where area = weight | Shneiderman 1992, https://www.cs.umd.edu/hcil/treemap-history/ ; Bruls, Huizing, van Wijk, "Squarified Treemaps" 2000, https://vanwijk.win.tue.nl/stm.pdf ; d3 reference impl https://d3js.org/d3-hierarchy/treemap | Containment hierarchies, size at a glance, uses 100% of the space, stable if sorted | Shows no cross-links (service->pod, pvc->pv). Deep nesting wastes border space. Aspect ratios fluctuate when data changes. | Very strong for ns->workload->pod or node->pod. Links must go in an overlay. | 10k leaves on Canvas 2D: layout is a few ms, drawing is about 10k `fillRect` calls, well under 16 ms | No inherent reading order; mirror the hierarchy in an ARIA tree |
| **Sunburst / icicle** | Space-filling adjacency layouts, radial (sunburst) or linear (icicle); depth = ring or row | Stasko & Zhang, "Focus+Context Display and Navigation Techniques for Enhancing Radial, Space-Filling Hierarchy Visualizations", InfoVis 2000 ; Kruskal & Landwehr, "Icicle Plots", 1983 ; https://d3js.org/d3-hierarchy/partition | Shows depth explicitly; every level is visible at once | Leaves get tiny (10k pods in one ring is about 0.04 deg each). Radial angles are hard to compare. | OK for ns->workload->pod. Cannot show node placement at the same time. | Arcs are costlier than rects. Icicle is fine; a sunburst with 10k arcs is borderline in SVG and fine on Canvas. | Icicle rows read linearly and suit keyboard navigation; sunburst angles are hard for screen magnifier users |
| **Adjacency matrix** | Rows and columns are entities; a cell marks a relation | Ghoniem, Fekete, Castagliola, "A Comparison of the Readability of Graphs Using Node-Link and Matrix-Based Representations", InfoVis 2004, https://ieeexplore.ieee.org/document/1382886 ; Henry & Fekete, "MatrixExplorer" 2006 | Dense graphs, no edge crossings, clusters show as blocks when ordered | Poor for paths and chains. Abstract, so it needs training. Uses n^2 space. | Good for a **namespace x node** placement matrix (aggregated pod count and health per cell): 40 x 100 = 4k cells | Excellent at the aggregate level | Grid structure maps directly to `role="grid"` keyboard navigation |
| **Sankey / layered flow** | Layered DAG; link width = quantity | Riehmann, Hanfler, Froehlich, "Interactive Sankey Diagrams", InfoVis 2005 ; https://github.com/d3/d3-sankey | Showing dependency chains and fan-out, which answers "what does this affect?" | Clutters with many small flows and needs aggregation. Loses containment. | Strong for Service -> Workload -> Pod -> PVC -> PV (the blast-radius chain) | Aggregated to workloads (about 800) this is fine. Individual pods need bundling or collapsing. | Linear left-to-right reading. Each column maps to a list, so it is keyboard-friendly. |
| **Hierarchical edge bundling** | Route edges along the hierarchy tree, shown radially or in a treemap, to cut clutter | Holten, "Hierarchical Edge Bundles", InfoVis 2006, https://ieeexplore.ieee.org/document/4015425 | Overlaying cross-links (service->pod) on a containment layout | Individual edges become unreadable; bundles show trends rather than facts | Good as an **overlay** on the treemap for service->pod, shown only for the focused item | Thousands of bezier curves are fine on Canvas. Draw only on focus. | Edges are decorative; the relation must also appear in the side panel as text |
| **Small multiples** | The same mini chart repeated per entity, with shared scales | Tufte, *Envisioning Information*, 1990, ch. 4 ; *The Visual Display of Quantitative Information*, 1983 | Comparing peers (100 nodes) at a glance; stable positions | Cross-entity relations are not shown. Each multiple is small. | Very strong for **node -> pod**: one rack per node | 100 multiples x about 100 pods each. Canvas is trivial. | Repetition helps learning. Each multiple is one focusable item. |
| **Pixel-oriented / heat-map grids** | One pixel or cell per data item, arranged by key | Keim, "Designing Pixel-Oriented Visualization Techniques: Theory and Applications", IEEE TVCG 2000, https://ieeexplore.ieee.org/document/841119 | Maximum density: 10k items on screen at once, with outliers popping out | Cells too small for glyphs, so it relies on colour | Good as the **lowest zoom** of any prototype (one cell per pod) | Best possible; can use `ImageData` / `putImageData` | Worst for colour-blind users unless size or pattern is added. Mitigate by enlarging failure cells (section 1). |
| **Node-link with containment (compound graphs)** | Graph nodes nested inside parent nodes; edges cross boundaries | Sugiyama & Misue, "Visualization of Structural Information: Automatic Drawing of Compound Digraphs", IEEE SMC 1991 ; Cytoscape.js compound nodes https://js.cytoscape.org/ ; ELK layered layout https://eclipse.dev/elk/ | Shows containment and links in one picture, the most "honest" structure | Layout is expensive and unstable; crossings explode | Represents everything at once (ns > workload > pod, plus svc and pvc links), but only for one namespace at a time | 10k compound nodes is infeasible to lay out interactively. Fine at about 500. | Hard to linearise. Needs a parallel tree or list. |

Cross-cutting sources: Okabe & Ito colour-universal design, https://jfly.uni-koeln.de/color/ ; WCAG 1.4.1 Use of Color, https://www.w3.org/WAI/WCAG21/Understanding/use-of-color.html ; WCAG 1.4.11 Non-text Contrast, https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html ; ARIA treegrid/tree pattern, https://www.w3.org/WAI/ARIA/apg/patterns/treegrid/ ; MDN canvas optimisation, https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas ; OffscreenCanvas, https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas

### Render tech decision

- **SVG / DOM**: one element per item, comfortable up to about 2k. At 10k, style recalculation and hit-testing cost 30-80 ms per frame on a laptop. This is the current `NamespaceCanvas` approach. It is rejected for the main surface but still used for the overlay chrome (breadcrumb, side panel, tooltip).
- **Canvas 2D (recommended)**: 10k `fillRect` plus a few hundred `strokeText` calls fit inside 4-6 ms. No dependency is needed, and it works with static export. Use these techniques:
  - Draw on a `devicePixelRatio`-scaled backing store.
  - Batch draws by fill style (one `beginPath` per status, `rect()` per item, a single `fill()`).
  - Cache hatch patterns once with `createPattern`.
  - Skip items smaller than 1 px.
  - Hit-test with a flat array of rects plus a uniform spatial grid, so lookup is O(1).
  - Redraw only on change, coalesced with `requestAnimationFrame`. Do not run a continuous loop except while a transition animates.
- **WebGL**: only needed beyond about 50k marks, or for continuous fisheye on every frame. The extra complexity is not justified here.
- No d3 in `package.json`, and none should be added. Squarify is about 40 lines (Bruls et al., algorithm in the paper), and layered columns are simple sorting.

### Shared keyboard model (all prototypes)

The canvas carries `tabindex="0"`, `role="application"` and `aria-roledescription="cluster map"`. A visually hidden **ARIA tree** (`role="tree"` with `aria-activedescendant`) mirrors the current zoom level's items, so screen readers announce "Pod web-7f9-x2 in Deployment web, namespace shop, status CrashLoopBackOff, 1 of 12".

| Key | Action |
|---|---|
| Arrow keys | Move focus between siblings (spatial: nearest centre in that direction) |
| Enter | Zoom into the focused item (next semantic level) |
| Esc / Backspace | Zoom out one level |
| `n` / `Shift+n` | **Jump to the next or previous broken item**, ordered by severity from `deriveProblems` |
| `/` | Focus the search box; typing filters and dims non-matches |
| `b` | Toggle the blast-radius overlay for the focused item |
| `?` | Show the key help |

The focus ring is 2 px `--color-primary-500` with a 1 px `--surface-bg` inner gap, visible on any fill. A polite live region announces each zoom change and the count of broken items in view.

## 3. Prototypes

All three share the data loader (`app/lab/_lib/useClusterGraph.ts`, which builds the graph from `/api/watch/stream` + `/api/nodes` + `/api/persistentvolumeclaims`), the form vocabulary (section 1), the theme reader, the keyboard model and `?synthetic=N`. Each is a single client page of about 300-400 lines.

### P1. `/lab/treemap`: Nested squarified treemap with semantic zoom and fisheye focus

**Encoding family:** space-filling containment (treemap) + focus+context.

- **Data:** the hierarchy is Namespace -> Workload (Deployment, via RS ownerRef / StatefulSet / DaemonSet / Job / "bare pods") -> Pod. Area = pod count, or requested CPU when `/api/metrics/pods` is available, toggled with `w`. Service->pod and pod->PVC links come from the stream and are used only for the overlay.
- **Form:** namespace regions are dashed, labelled rectangles. Each workload is a solid-bordered sub-rectangle with its kind glyph (hexagon, triangle, ...) in the top-left. Pods are square cells laid out in a uniform sub-grid inside the workload, not squarified, so pods are equal-sized squares and squares mean pods. Services and PVCs do not take area; they appear as circle and cylinder badges along the workload's bottom edge (one badge per service selecting it, one per PVC mounted).
- **Colour:** section 1. A workload's border takes the worst status of its pods, plus the glyph. Namespace label tabs show a count of broken pods with an X glyph.
- **Zoom levels (semantic, Enter/Esc or wheel):**
  1. *Cluster:* all namespaces as regions. Workloads appear as plain rectangles; pods render as 1-3 px pixel cells. Failed pods are drawn 1 px larger and at full alpha. Only namespace labels are shown.
  2. *Namespace:* the focused namespace gets about 70% of the area. **Fisheye:** the others are squashed into a strip, stay readable as a name plus a broken count, and remain clickable. Workload labels, kind glyphs, ready x/y and service/PVC badges are shown; pods are 6-12 px with status glyphs.
  3. *Workload:* the focused workload fills the main area with each pod as a card-sized square (name tail, restarts, node name). Sibling workloads stay as a 1-row strip. The side panel lists the selected services and PVCs.
- **Blast radius (`b` or click on a broken item):** draws hierarchical-edge-bundled curves (Holten) from the broken pod to the services that select it and the PVCs it mounts. Every other pod behind the same service gets the pulsing "affected" outline. The panel shows text such as "Service `cart` (3/5 endpoints ready), PVC `cart-data` -> PV `pv-123`".
- **Find broken in <10 s:** failures are the only full-alpha marks on the screen, and namespace tabs show broken counts. Pressing `n` jumps focus straight to the worst item and zooms to level 2 with the blast radius on.
- **Render:** Canvas 2D. Squarify runs on namespaces and workloads only (about 850 rects); pods use simple grid packing, so layout stays O(n) and under 5 ms. Layout is cached and recomputed only when membership changes. Status changes repaint without relayout, which keeps positions stable.
- **Strength / risk:** best at "what is this and what is it inside". Node placement is invisible; it appears only as text at zoom 3.

### P2. `/lab/racks`: Node racks, small multiples with pixel-oriented pods

**Encoding family:** small multiples + pixel-oriented display, organised by **physical placement**.

- **Data:** `/api/nodes` + `/api/health/nodes` (status, allocatable and used CPU/mem) + pods from the stream (`spec.nodeName`, owner, namespace). Pending pods with no node go in a dedicated "Unscheduled" rack at the start.
- **Form:** each node is a rack: a fixed-size rounded rectangle with a header (name, role badge with a crown glyph for control-plane, two thin CPU/mem bars from HealthView's metrics). Inside, pod squares are **sorted and grouped by namespace**, with a 2 px gap and a thin dashed separator between namespace runs, so the namespace stays visible inside the node. A NotReady node gets a dotted outline, the "?" glyph, and a hatched overlay across the whole rack. Racks sit in a grid ordered by name, or by broken count with `s`, which keeps positions stable by default.
- **Colour:** section 1. In addition, **one namespace can be highlighted** (via `/` or a click on a pod): its pods across all racks get the `--color-primary-500` outline and everything else dims to 30%. This shows how a namespace or workload is spread across nodes (anti-affinity, hot spots).
- **Zoom levels:**
  1. *Fleet:* 100 racks (about 10 x 10) each about 120 x 80 px. Pods are 2-4 px pixel cells and only the node name is shown. Racks with problems show a header badge with a count and an X glyph.
  2. *Rack row:* the focused rack is enlarged to about 50% of the screen (fisheye-style focus) with its neighbours in a row. Pods are 10-14 px with glyphs, the namespace runs are labelled, and the CPU/mem bars carry numbers.
  3. *Pod detail:* the focused pod is enlarged in place. The side panel shows owner chain (Deployment -> RS -> Pod), services selecting it, PVC -> PV, restarts and the last events (`/api/events`).
- **Blast radius:** when a *node* is broken, every workload with a pod on that node is listed, and those workloads' pods on **other** racks get the affected outline, showing remaining capacity elsewhere. When a *pod* is broken, its service siblings across racks are outlined.
- **Find broken in <10 s:** a broken node is a whole hatched rack, unmistakable at fleet zoom. Broken pods are full-alpha X cells in otherwise quiet racks, and `n` cycles through them node by node.
- **Render:** Canvas 2D. The layout is a fixed grid, O(n), with no layout algorithm. At fleet zoom, pod cells under 3 px could be painted through one `ImageData` buffer, but `fillRect` batching is enough. This is the simplest of the three to build.
- **Strength / risk:** best at node->pod and "is the problem the machine or the app". The workload hierarchy is shown only through highlight and the side panel.

### P3. `/lab/flow`: Layered dependency flow (service -> workload -> pod -> volume)

**Encoding family:** layered DAG / Sankey-style flow + compound grouping, organised by **dependency**.

- **Data:** five columns: **Service** (circle) -> **Workload** (hexagon/triangle) -> **Pod groups** (squares) -> **PVC** (cylinder outline) -> **PV** (filled cylinder). Edges come from `spec.selector`, ownerRefs, `spec.volumes` and PVC `volume`. Within each column, rows are grouped by namespace, using a dashed namespace band spanning all columns (the compound part). The **Node** appears as a small rack chip on each pod group.
- **Aggregation (needed for 10k):** pods are collapsed per workload into one bar of height ∝ replica count, filled as a stacked pixel strip by status (ok / pending hatch / failed X). Link width ∝ pod count (Sankey). Ingresses are left out of scope for now.
- **Form:** kinds are column position *and* shape. You can tell a service from a PVC without reading anything, because a circle sits on the left and a cylinder on the right.
- **Colour:** section 1. Links are `--surface-border-strong` at rest. On focus, the upstream and downstream path is drawn in `--color-primary-500`, and broken paths are drawn in `--status-failed` **with a dashed stroke**, so the dash pattern encodes broken without relying on hue.
- **Zoom levels:**
  1. *Cluster:* namespace bands are collapsed to one row each, with aggregate counts per column ("12 svc · 30 wl · 410 pods · 18 pvc") and an X badge if anything in the band is broken. Bands that contain problems sort to the top.
  2. *Namespace:* one band is expanded to individual services, workloads, aggregated pod bars, PVCs and PVs, joined by bundled links. The other bands stay collapsed above and below (context).
  3. *Workload:* the pod bar explodes into individual pod squares, each linked to its PVC and node chip. Sibling workloads stay collapsed in place.
- **Blast radius:** this is the core of P3. Focusing any item highlights everything reachable upstream (who depends on me: services, so the user-facing impact) and downstream (what I depend on: PVC/PV/node). The side panel reads as a sentence, for example: "PV `pv-123` is Released -> PVC `db-data` Pending -> 1/3 pods of StatefulSet `db` -> Service `db` has 2/3 ready endpoints."
- **Find broken in <10 s:** problem bands sort to the top at cluster zoom with X badges, and dashed red paths show impact direction. `n` focuses the worst item with its path already highlighted. This prototype answers "what does it affect" most directly.
- **Render:** Canvas 2D. The layout is a simple per-column sort, ordered by namespace, then by barycentre of linked items in the neighbouring column for one or two sweeps (a light Sugiyama crossing reduction), which takes about 2-3 ms for about 2k aggregated nodes. Links are quadratic beziers. Only links of the expanded band are drawn individually; collapsed bands draw one ribbon per column pair.
- **Strength / risk:** best at relations and impact. It is the weakest on physical placement and the most layout code of the three, and selector-less services or headless edge cases need explicit "no pods" handling.

## 4. Rubric

Scale: 1 (fails) to 5 (excellent) per criterion. "Find broken <10s" is measured with a fresh user and the synthetic dataset with 5 injected faults (1 NotReady node, 1 CrashLoop deployment, 1 Pending PVC, 2 stray failed pods); score = how many of 5 they locate *and* name the impact of within 10 s each. "60fps" is measured with Chrome DevTools Performance at `?synthetic=10000` while panning and zooming (5 = p95 frame < 16 ms, 3 = < 33 ms, 1 = > 100 ms). "Colour-blind safe" is checked with the DevTools vision deficiency emulator (deuteranopia, protanopia, achromatopsia): can all 5 status states still be told apart? "Keyboard" means every task above can be done without a mouse.

### Predicted scores (before building)

| Prototype | Find broken <10s | 60fps @100 nodes/10k pods | Readable at 3 zooms | Colour-blind safe | Keyboard | Total /25 |
|---|---|---|---|---|---|---|
| P1 Treemap (`/lab/treemap`) | 4 | 4 | 4 | 4 | 4 | **20** |
| P2 Racks (`/lab/racks`) | 4 | 5 | 4 | 3 | 4 | **20** |
| P3 Flow (`/lab/flow`) | 5 | 4 | 3 | 4 | 4 | **20** |

Rationale for the predictions:
- P1 loses on impact, because links are only an overlay.
- P2 has the cheapest render. Its fleet-zoom cells of 2-4 px are too small for glyphs, so it leans on size and alpha, hence a 3 for colour-blind safety.
- P3 is best at impact, but zoom 1 is abstract (counts, not shapes) and dense link areas get busy, hence a 3 for readability.

### Re-score after building (B-009, measured)

Data: live `licht-dev` (101 nodes: 100 kwok + control plane, ~10k pods across `scale-1..20`, plus the faults in `scripts/lab-broken.yaml`: ImagePullBackOff behind a Service, a Pending PVC blocking a pod, an unschedulable pod) and the seeded generator at `?synthetic=10000` (100 nodes, 40 namespaces, 10k pods, ~2% failed). Viewport 1440 x 900, headless Chromium, `LAB_RECORD=1 npx playwright test e2e/lab.spec.ts`. Numbers are in `perf/lab-metrics.json` (`lab_*`).

| Prototype | Draw p95, live 10k | Draw p95, synthetic 10k | rAF fps while panning + zooming | First render | `n` focuses worst problem at |
|---|---|---|---|---|---|
| P1 Treemap | 3.5 ms | 7.8 ms (11 259 marks) | 60.4 | 525 ms | 0.87 s after navigation |
| P2 Racks | 1.5 ms | 1.6 ms (10 095 marks) | 60.4 | 534 ms | 0.86 s |
| P3 Flow | 0.8 ms | 0.9 ms (12 133 marks) | 60.4 | 523 ms | 0.91 s |

fps is capped by vsync, so draw p95 (time inside one `draw()`) is the meaningful number; every prototype stays well inside the 16 ms frame budget, and the e2e asserts p95 < 16 ms. "Find broken" was measured as a scripted proxy (load, Tab to the map, press `n`, check that the focused id is in `deriveProblems` order and the blast radius panel opened), not with fresh users. Colour-blind safety was checked with Chromium's vision-deficiency emulation (`docs/ui/treemap-deuteranopia.png`, `racks-protanopia.png`, `flow-achromatopsia.png`): in all three, failed (X), pending (hatch), completed (outline + check), not ready (notch) and unknown (dotted + ?) stay distinct without hue. The palette validator confirms why this matters: `--status-running` vs `--status-pending` is only ΔE 5.7 under protanopia, below the floor, so hue alone would fail.

| Prototype | Find broken <10s | 60fps @100 nodes/10k pods | Readable at 3 zooms | Colour-blind safe | Keyboard | Total /25 | Notes |
|---|---|---|---|---|---|---|---|
| P1 Treemap | 5 | 5 | 4 | 4 | 4 | **22** | Namespaces with problems are placed first (top-left) with at least 6% area and a "(n broken)" label, so faults are never a sliver at the edge. Failed pods are the only full-alpha marks. At zoom 1 the pod cells are 3-6 px, too small for glyphs, so separation there rests on alpha, size and position. Shows containment (namespace > workload > pod) best; node placement is text only. Highest draw cost of the three, still half the budget. |
| P2 Racks | 4 | 5 | 4 | 4 | 4 | **21** | Racks with problems sort first and lead their label with "n broken:"; unscheduled pods get their own hatched rack. Best answer to "is it the machine or the app". Impact (which service, which PVC) appears only in the side panel sentence, not on the map. The 8 px header text at fleet zoom is near the legibility limit. |
| P3 Flow | 5 | 5 | 3 | 5 | 4 | **22** | Answers "what does it affect" most directly: broken bands first, dashed links on broken paths (works even in achromatopsia), and the blast path sentence. Zoom 1 is a tall, width-fitted list that needs scrolling with 20+ namespaces, so most of the cluster is off screen and big workloads collapse into pod stripes. |

Keyboard (all three): Tab reaches the map (`role="application"`, visible 2 px focus ring), arrows move spatially between siblings, Enter zooms into the focused item and focuses its worst child, Esc/Backspace zooms out, `n`/`N` cycle problems, `b` toggles the blast radius, `+`/`-` zoom. A hidden ARIA tree and a polite live region announce the focused item. All score 4, not 5, because `/` search and `?` key help from section 2 are not built yet.

### Recommendation: P1 Treemap as the overview, with P3's dependency path in the detail panel

P1 and P3 tie on points, and P1 wins on the requirement that breaks the tie: neighbours stay visible. The treemap puts all 10k pods, every namespace and every workload on one screen with no scrolling, the form of each region says what it is (dashed namespace, hexagon or triangle workload, square pod, circle and cylinder badges for services and PVCs), and the problem namespace is pinned top-left with its broken count, so "what is broken" is answered at first glance and `n` lands on it in under a second. P3 is better at "what does it affect", but at cluster zoom it is a long list where most neighbours are off screen. That strength travels well as text: the blast-radius sentence and outlined related items already work on top of the treemap. For integration, build P1 as the map, keep P3's Service -> Workload -> Pod -> PVC -> PV path as the side-panel view for the focused item, and add P2's per-node grouping as a toggle (group pods by node instead of workload) rather than a separate view.

Remaining gaps before integration: live updates are not wired (the lab loads one compact snapshot from `/api/topology` and needs a delta stream in the same slim shape); `/` search and `?` help are missing; find-broken still needs a timed session with real users.

The pre-build guess that racks plus a flow panel would win was refuted: the treemap overview with the flow path as text scored higher, because racks hide impact and flow hides neighbours.

Classic view removed after user feedback (2026-12-18).
