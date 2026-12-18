---
name: licht-report
description: Update the run state files (agent/status.json, agent/backlog.json, agent/progress.md), commit and push. Use at the end of every task and every ~10 minutes while running.
---
# licht-report

Schema: agent/README.md. Prefer `node agent/tools/state.mjs <agent|item|note|log|run|verify|question> ...` (usage in file header). Raw node edit also works, e.g.
```
node -e 'const f="agent/backlog.json",j=require("./"+f);const i=j.items.find(x=>x.id==="B-010");i.status="qa";i.evidence.push("perf/last-verify.json");require("fs").writeFileSync(f,JSON.stringify(j,null,2)+"\n")'
```
1. Role agents (in worktrees): do NOT edit agent/*.json or agent/progress.md (orchestrator owns them; avoids merge conflicts).
   End your final report with: backlog id, proposed status (qa|failed), branch, commit SHA, evidence paths/commands, verify result line.
2. Orchestrator, per event:
   - backlog item: status (todo|doing|qa|done|cut), owner, branch, evidence (repo paths or URLs).
   - status.json: agents[] row (status, task, lastActivity ISO); append activity `{ts,who,text}`; set run.updatedAt, run.spentUsd; append perf/last-verify.json to verify[].
   - progress.md: one line per finished task; handoff block at cycle end (running / next / traps).
3. Commit: `git add agent docs perf && git commit -m "docs: update run state"`.
4. Push only agent branches (no -q/-f flags; the guard blocks them): `git push origin agent/integration` (or your agent/topic branch). On failure set run.pushOk=false + run.notice and continue.
