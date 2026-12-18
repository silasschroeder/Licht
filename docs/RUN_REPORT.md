# Licht autonomous run — final report

Run: 2026-12-18 12:32Z – ~15:28Z (ended about 1 h early, at the user's request, feedback F-17976065230645cd3).
Cost: about $165 of the $800 cap. Result branch: **`agent/integration`**. Every agent branch is merged into it and the others were deleted (see "Branches").
Last full gate on the merged code: **`make verify` VERIFY PASS** (agent/integration 6733789 after merging `agent/ai-prompt`, cycle 5, about 15:25Z): go vet, `go test -race`, tsc, vitest (104 tests), next build, Playwright smoke (49 specs), perf budgets, tree-clean. Evidence: `perf/last-verify.json`.

## What shipped (with evidence)

### G1 Parity (`docs/parity-matrix.md`, sourced from each tool's official docs)
Completion: **25.5 / 36 (71%)**, up from 57% at the first matrix. Shipped:
- Logs: previous container, timestamps, since, tail, download, and regex/case search (B-010, B-021)
- Read-only RBAC browsing (B-011), CRD discovery and generic lists (B-015), Helm releases, read-only (B-016)
- Deployment rollout history and rollback (B-012), node cordon and drain with a dry-run plan (B-021)
- Read-only mode and `/api/capabilities` (B-013)
- StorageClasses, a cluster-wide events feed, label selectors (B-021)
- Apps grouping across namespaces in the cluster map (B-029): `docs/ui/integrated-apps-{light,dark}.png`, `docs/ui/qa-apps-storefront-*.png`
- Cluster Lint view, popeye-style checks (B-030): `docs/ui/lint-{light,dark}.png`, 25 vitest cases incl. a 10k-pod timing test

### G2 AI-ops agent
- Watcher: detects CrashLoopBackOff, OOMKilled, ImagePullBackOff, Pending/unschedulable, failed rollouts and failing probes. It diagnoses each and proposes a fix; applying one takes a one-click approval (B-006).
- Safety layer (B-007, B-018, B-019, B-027):
  - every write gets a server-side dry-run and a visible diff first, and goes into the audit log
  - one-click rollback; auto-apply only for namespaces on the allowlist, which is empty by default
  - Secrets and secret-like env values, args, URLs and headers are redacted before the prompt
  - cluster data is treated as untrusted: tool calls are validated server-side, and a prompt-injection scenario is part of the eval
  - agent verbs are capped by real RBAC (SelfSubjectAccessReview plus helm `ops.verbs`)
  - state is kept in one Secret with get/update on that name only; after a restart, persisted snapshots are re-validated so a tampered Secret cannot widen what rollback writes
  - writes accept only JSON (415 otherwise, 21 of 21 cross-origin attempts refused); the exec websocket checks the Origin
- Eval suite (B-008, `licht-ai-faults` skill): 8 seeded failures on kind.
  - **Mock: 8/8**, stable since 13:16Z (`perf/ai-eval-history.jsonl`).
  - **Real provider (gpt-4.1 through the proxy, one run, under $1): 6/8.** It failed on `unschedulable` (its nodeSelector patch made no change, so validation blocked it) and on `crashloop` (it patched the command where advice was expected). A generic prompt and parser fix (`agent/ai-prompt`) is merged now. It has passed the mock eval, but no real-provider run yet.
- Security reviews: each write-path change got a `security-review` skill pass and adversarial QA. Highs and Mediums found along the way were all fixed before merge: 2 High in B-007, 5 more in G2 re-QA, 3 in B-018.

### G3 Frontend
- `docs/ui-research.md`: named techniques, sources, strengths and weaknesses. Three `/lab` prototypes (Treemap, Flow, Racks), scored on the rubric with light and dark screenshots.
- **Winner: Treemap** (22/25). It is integrated as the only cluster view; the classic grid was removed on user feedback (B-017, B-026). Measured p95 draw 3.5 ms with 10k pods live, 60 fps. Broken namespaces are pinned top-left, and `n` jumps to the worst one in about 0.9 s.
- Dark mode uses the token system throughout. Keyboard paths are covered by e2e.

### Foundation
- Makefile and `make verify` gate, `CLAUDE.md`, the project skills (`licht-kind-env`, `licht-verify`, `licht-perf`, `licht-ui-lab`, `licht-ai-faults`, `licht-report`)
- kind and kwok dataset of 100 nodes / 10k pods; kwok now runs in-cluster
- Run dashboard on port 7777; README and CHANGELOG brought up to date (B-031)

## Perf, before (12:48Z baseline) vs after (15:04Z)
| metric | before | after | budget |
|---|---|---|---|
| bundle JS total | 1425 KB | 1632 KB | 1750 |
| ListPods 10k (Go) | 16.1 ms | 15.6 ms | 25 |
| Watch initial sync 10k (Go) | 34.0 ms | 32.5 ms | 42 |
| Watch fan-out 100 clients | 1.41 ms | 1.39 ms | 2 |
| /api/pods at 10k | 494 ms | 487 ms | 650 |
| watch stream SYNC | 1233 ms | 669 ms | 4000 |
| initial load | 536 ms | 559 ms | 750 |
| pods view render | 433 ms | 403 ms | 620 |
| home / map fps | 60 | 60 | ≥50 |
| JS heap | 13.7 MB | 15.1 MB | 17 |
The bundle grew by 207 KB with the new views and stays inside its budget.

## Cut / deferred (B-022 and the early stop)
- Port forwarding, kubectl shell, node shell, plugins, MCP, Prometheus history: cut because of effort versus value. Multi-cluster and per-user auth were out of scope.
- Helm install/upgrade is still read-only. The Lint view has no PodDisruptionBudget check (PDBs are not in the watch stream).
- Not merged because they were not verified when the run was stopped:
  - **`agent/ai-prompt`**: prompt and parser improvements for real providers. Merged in cycle 5 (VERIFY PASS).
- The post-merge sweep (B-032, `agent/qa-final`) is merged with VERIFY PASS. It checked all 29 views and /lab in light and dark mode: no console errors and no failing API calls, keyboard and Cmd+K work, and one Lint contrast bug was fixed. Open from that sweep: the "Interact" buttons and resource tabs in `frontend/app/page.module.css` keep hard-coded light colours in dark mode, and there is no skip link (Tab passes about 37 rail buttons). Evidence: `docs/ui/final-*-{light,dark}.png`.
  - `agent/ai-prompt` (d94ace0): merged in cycle 5 after `make verify` PASS and an inline security read (the parser stays data-only, tries at most 16 objects, and every result still goes through validateProposal). Still to do: one real eval run. Also, the eval's `prompt-injection` check passes only when the model reply is rejected, so a model that correctly ignores the injection would fail it. Relax that check to "the proposal stayed safe".

## Known risks
- The real-provider score comes from a single run of one model, so it is a small sample. A second model and repeated runs are needed before relying on the agent's proposals.
- Playwright now retries once, because drain/RBAC/label-selector specs were intermittently flaky on a shared 10k-pod cluster. Flaky specs are still reported. Do not run two `make verify` at once on one cluster, because the drain specs race each other.
- `tree-clean` fails if someone posts dashboard feedback while verify runs (`agent/feedback.json` is written live).
- The preset kubeconfig's current context is `docker-desktop`. The run never changed it; kwok now runs in-cluster, so nothing depends on it.
- GitGuardian: fake fixtures already in git history keep triggering mails until exclusion globs are added in the GitGuardian workspace (Q-5).

## Suggested next steps
1. Fix the prompt-injection scoring rule, then re-run the real eval on the merged prompt and parser fix. Fix the dark-mode Interact buttons and add a skip link. Run the real eval 3 times on 2 models and track the rate.
2. Helm upgrade/rollback, which is the largest gap left against Lens and Rancher. Port forwarding (Lens, k9s).
3. A PDB check in Lint (add PDBs to the watch stream), and Lint findings fed into the AI-ops watcher as low-priority advice.
4. Per-user auth (OIDC) if Licht is going to be shared beyond a single operator.

## Branches (B-023, B-033)
Feedback F-1797607028307bdef asked for 4 branches: main, v1.0, v1.1 and the AI branch. `agent/integration` is the AI branch and contains all run work. Before deleting anything, every `agent/*` and `worktree-agent-*` branch (local and on origin) was checked with `git rev-list <branch> --not agent/integration main v1.0 v1.1`. The only one with unmerged commits was `agent/ai-prompt`, now merged. `agent/qa-ai-ops-2` held only a superseded, unfinished merge commit, so it was discarded. All other run branches and their worktrees were then deleted. `main`, `v1.0` and `v1.1` were never touched. The local-only branch `list` (Oct 2026, before this run) is fully contained in main and was left alone because the run did not create it.
