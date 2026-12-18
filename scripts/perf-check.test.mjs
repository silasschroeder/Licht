// node --test scripts/perf-check.test.mjs : perf-check must fail on missing/over metrics, skip only e2e-flagged ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const run = (budgets, metrics, env = {}) => {
  const root = mkdtempSync(join(tmpdir(), "perfchk-"));
  mkdirSync(join(root, "perf"));
  writeFileSync(join(root, "perf/budgets.json"), JSON.stringify(budgets));
  if (metrics) writeFileSync(join(root, "perf/frontend-metrics.json"), JSON.stringify(metrics));
  const r = spawnSync("node", [new URL("perf-check.mjs", import.meta.url).pathname], { env: { ...process.env, PERF_E2E: "", ...env, PERF_ROOT: root }, encoding: "utf8" });
  return { code: r.status, out: r.stdout };
};

test("within budget passes", () => assert.equal(run({ a: { max: 5 } }, { a: 4 }).code, 0));
test("over max fails", () => assert.equal(run({ a: { max: 5 } }, { a: 6 }).code, 1));
test("below min fails", () => assert.equal(run({ a: { min: 50 } }, { a: 30 }).code, 1));
test("missing budgeted metric fails", () => {
  const r = run({ a: { max: 5 } }, null);
  assert.equal(r.code, 1);
  assert.match(r.out, /MISSING a/);
});
test("missing e2e metric is skipped without PERF_E2E, fails with it", () => {
  assert.equal(run({ a: { max: 5, e2e: true } }, null).code, 0);
  assert.equal(run({ a: { max: 5, e2e: true } }, null, { PERF_E2E: "1" }).code, 1);
});
