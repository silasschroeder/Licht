#!/usr/bin/env bash
# make verify: go vet + go test -race, frontend typecheck + vitest + build, Playwright smoke, perf vs perf/budgets.json.
# Prints a compact PASS/FAIL table and writes perf/last-verify.json. Exit 1 on any FAIL.
# SKIP_E2E=1 skips Playwright (e.g. no kind cluster).
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
LOG=$(mktemp -d)/verify; mkdir -p "$LOG"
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
if [ "${SKIP_E2E:-}" = 1 ]; then results+=("e2e-smoke|SKIP|0s")
else run e2e-smoke "cd frontend && npx playwright test --reporter=line"; fi
run perf "node scripts/perf-check.mjs"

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
