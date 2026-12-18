# agent/ state files

Read by the dashboard (`agent/dashboard/server.mjs`, port 7777) live from disk.

## status.json
```
run:     { cycle, startedAt, deadline (ISO), budgetUsd, spentUsd, updatedAt, pushOk (bool), notice (string, shown prominently if non-empty) }
agents:  [{ name, role, task, branch, status: running|idle|done|failed, lastActivity (ISO) }]
verify:  [{ ts, commit, branch, result: PASS|FAIL, checks: [{ name, result, detail }] }]   # newest last
perf:    [{ ts, commit, metric, value, unit, budget }]                                     # newest last, trend per metric
parity:  { covered, total }   # from <!-- parity: covered=NN total=MM --> in docs/parity-matrix.md
aiEval:  [{ ts, commit, provider: mock|real, passed, total }]
uiDecisions: [{ id, title, text, screenshots: [repo-relative paths under docs/ui/] }]
openQuestions: [{ id, text, default }]
activity: [{ ts, who, text }]   # newest last
```
## backlog.json
```
items: [{ id: "B-NNN", title, goal: G1|G2|G3|infra, status: todo|doing|qa|done|cut, owner, branch, evidence: [url or repo path], notes }]
```
## feedback.json
Array of `{ id, ts, target, type: comment|request-change|approve|reject, text, status: new|ack|done, reply? }`,
appended by `POST /api/feedback`. The orchestrator acks and resolves entries.
