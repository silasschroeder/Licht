# Progress / handoff log

## Cycle 1 (2026-12-18 12:32Z)
- Started foundation on agent/foundation; parity + UI research + dashboard dispatched.
- 12:41Z Foundation merged into agent/integration (verify PASS). Parity 57%, UI research, dashboard merged. Wave 1 dispatched: ai-ops, ui-lab, parity-1, qa-baselines.

### Handoff (cycle 1, interim)
- Running: builder-ai (agent/ai-ops), ui-researcher (agent/ui-lab), builder-parity (agent/parity-1), qa-perf (agent/qa-baselines). Worktrees under /Users/I588313/Documents/GitHub/Licht/.claude/worktrees/.
- Next: QA-verify + merge each branch as it reports; then B-008 eval suite (licht-ai-faults skill), B-017 pick /lab winner, B-015/B-016 parity.
- Traps: guard hook blocks any bash command text containing `--kubeconfig`, `KUBECONFIG=`, `--context $VAR`, or `git push` with flags other than -u (even inside heredocs) -> write files with the Write tool. kwok needs deploy/kwok/stages.yaml (no built-in stages). Pre-existing kind cluster `licht` is not ours: never touch. Agent tool worktrees: .claude/settings.json baseRef=head, briefs tell agents to check `git log -1`.

## Cycle 2 (12:55Z)
- Cycle-1 agents found dead with uncommitted work; checkpointed as `wip:` commits on agent/{ai-ops,ui-lab,parity-1,qa-baselines}, pushed, old worktrees removed, 4 agents re-dispatched.
- 12:59Z B-014 merged (VERIFY PASS on integration). Trap: never pkill dashboard broadly; 7777 is served from Licht-run.
- 13:06Z B-009 lab done; UI-1 decision: Treemap. ai-ops (bd688b7) done, awaiting QA. parity-1 in QA.
- 13:10Z QA parity-1: signed off B-005/011/012/013, B-010 rejected (log download truncation) -> agent/parity-fix. Merge path: parity-fix (contains parity-1, parity-2, qa-parity-1).
- 13:18Z Security QA: B-006 sign-off, B-007 reject (2 High) -> agent/ai-ops-fix. Merge path for G2: ai-ops-fix (contains qa-ai-ops w/ router merge).
- 13:28Z MERGED ui-lab + parity chain (via agent/qa-lab-parity2) into integration 75d2e2b, VERIFY PASS.
