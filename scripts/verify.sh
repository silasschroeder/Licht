#!/usr/bin/env bash
# make verify: go vet + go test -race, frontend typecheck + vitest + build, Playwright smoke, perf vs perf/budgets.json.
# Prints a compact PASS/FAIL table and writes perf/last-verify.json. Exit 1 on any FAIL.
# Run outputs go to gitignored paths (perf/out/, perf/last-verify.json, perf/go-bench.txt); the final "tree-clean" check FAILs
# if verify changed any tracked file or left new untracked ones (compared with the state before it started).
# SKIP_E2E=1 skips Playwright (e.g. no kind cluster).
# PERF_E2E=1 also runs the slow frontend perf spec (frontend/e2e/perf.spec.ts, ~1 min, needs `make kind-scale`)
#   and enforces its budgets; without it those budgets are reported as "skip" (see perf-check.mjs).
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
LOG=$(mktemp -d)/verify; mkdir -p "$LOG" perf/out
BEFORE=$(git status --porcelain)
results=()
run() { # name, command...
  local name=$1; shift
  local t0=$SECONDS
  if (eval "$@") >"$LOG/$name.log" 2>&1; then results+=("$name|PASS|$((SECONDS - t0))s")
  else results+=("$name|FAIL|$((SECONDS - t0))s  (log: $LOG/$name.log)"); tail -15 "$LOG/$name.log" >&2; fi
}
run go-vet "cd go && go vet ./..."
run go-test "cd go && go test -race -count=1 ./..."
run fe-typecheck "cd frontend && npx tsc --noEmit"
run fe-vitest "cd frontend && npx vitest run"
run fe-build "cd frontend && npm run build"
rm -f perf/out/frontend-metrics.json # never let a stale (untracked) file satisfy budgets; perf/out/ is gitignored
if [ "${SKIP_E2E:-}" = 1 ]; then results+=("e2e-smoke|SKIP|0s")
else run e2e-smoke "cd frontend && npx playwright test --reporter=line"; fi
run perf-selftest "node --test scripts/perf-check.test.mjs"
run go-bench "make bench"  # fresh numbers for perf-check (perf/go-bench.txt is untracked)
run perf "node scripts/perf-check.mjs"
# tree-clean: verify must not leave new changes behind (pre-existing local edits are ignored, so a dirty WIP tree still works).
AFTER=$(git status --porcelain)
DIRTY=$(comm -13 <(printf '%s\n' "$BEFORE" | sort) <(printf '%s\n' "$AFTER" | sort))
if [ -z "$DIRTY" ]; then results+=("tree-clean|PASS|0s")
else results+=("tree-clean|FAIL|0s  (verify modified: $(printf '%s' "$DIRTY" | tr '\n' ';' | sed 's/;$//'))"); printf 'tree-clean: verify modified files:\n%s\n' "$DIRTY" >&2; fi

fail=0
printf '\n%-14s %-5s %s\n' CHECK RESULT DETAIL
for r in "${results[@]}"; do IFS='|' read -r n s d <<<"$r"; printf '%-14s %-5s %s\n' "$n" "$s" "$d"; [ "$s" = FAIL ] && fail=1; done
cat "$LOG/perf.log" 2>/dev/null
node -e '
const [rows, commit, branch] = [process.argv[1], process.argv[2], process.argv[3]];
const checks = rows.split("\n").filter(Boolean).map(r => { const [name, result, detail] = r.split("|"); return { name, result, detail }; });
const out = { ts: new Date().toISOString(), commit, branch, result: checks.some(c => c.result === "FAIL") ? "FAIL" : "PASS", checks };
require("fs").writeFileSync("perf/last-verify.json", JSON.stringify(out, null, 2));
' "$(printf '%s\n' "${results[@]}")" "$(git rev-parse --short HEAD)" "$(git branch --show-current)"
[ $fail = 0 ] && echo "VERIFY PASS" || echo "VERIFY FAIL"
exit $fail
