import { describe, it, expect } from "vitest";
import {
  Proposal,
  auditRetentionNote,
  approveLabel,
  canApprove,
  diffStats,
  groupPermissions,
  parseDiff,
  settingsBody,
  toggleAction,
  toggleNamespace,
  validNamespace,
} from "./opsLogic";

const base: Proposal = {
  id: "p1",
  incidentId: "i1",
  source: "mock",
  explanation: "x",
  action: "patch",
  target: { kind: "Deployment", namespace: "shop", name: "web" },
  diff: "--- live\n+++ proposed (dry-run)\n@@ -1,2 +1,2 @@\n a: 1\n-image: bad\n+image: good\n",
  dryRunOk: true,
  status: "proposed",
};

describe("opsLogic", () => {
  it("parses diff lines and counts changes", () => {
    const lines = parseDiff(base.diff);
    expect(lines.map((l) => l.type)).toEqual(["file", "file", "hunk", "ctx", "del", "add"]);
    expect(lines[4].text).toBe("image: bad");
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
    expect(parseDiff("")).toEqual([]);
  });

  it("only approves proposed, dry-run-ok proposals with a visible diff", () => {
    expect(canApprove(base)).toBe(true);
    expect(canApprove(null)).toBe(false);
    expect(canApprove({ ...base, dryRunOk: false })).toBe(false);
    expect(canApprove({ ...base, diff: " " })).toBe(false);
    expect(canApprove({ ...base, status: "blocked" })).toBe(false);
    expect(canApprove({ ...base, status: "applied" })).toBe(false);
  });

  it("labels the approve button with what it does", () => {
    expect(approveLabel(base)).toBe("Apply change to Deployment web");
    expect(approveLabel({ ...base, action: "restore" })).toBe("Roll back Deployment web");
    expect(approveLabel({ ...base, action: "none" })).toBe("Nothing to apply");
  });

  it("toggles allowlist entries and actions", () => {
    expect(toggleNamespace([], "b")).toEqual(["b"]);
    expect(toggleNamespace(["b"], "a")).toEqual(["a", "b"]);
    expect(toggleNamespace(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleAction(["delete"], "patch")).toEqual(["patch", "delete"]);
    expect(toggleAction(["patch"], "patch")).toEqual([]);
    expect(validNamespace("faults-x")).toBe(true);
    expect(validNamespace("Bad_NS")).toBe(false);
  });

  it("groups effective permissions by action and strips view fields before save", () => {
    const row = (action: "patch" | "restore", kind: string, effective: boolean) => ({
      action,
      verb: action === "restore" ? "update" : action,
      kind,
      enabled: true,
      granted: true,
      rbac: effective,
      effective,
      reason: effective ? undefined : "not permitted by RBAC",
    });
    const g = groupPermissions([row("restore", "deployment", true), row("patch", "deployment", false), row("patch", "daemonset", true)]);
    expect(g.map((x) => [x.action, x.verb, x.rows.length])).toEqual([
      ["patch", "patch", 2],
      ["restore", "update", 1],
    ]);
    expect(groupPermissions(undefined)).toEqual([]);
    const body = settingsBody({ autoApplyNamespaces: ["a"], enabledActions: ["patch"], permissions: [], verbCeiling: [] } as never);
    expect(Object.keys(body).sort()).toEqual(["autoApplyNamespaces", "enabledActions"]);
  });

  it("an RBAC-denied proposal cannot be approved", () => {
    expect(canApprove({ ...base, status: "blocked", rbacDenied: true })).toBe(false);
  });
});

describe("auditRetentionNote", () => {
  it("states the cap and that memory-only state is lost on restart", () => {
    const n = auditRetentionNote(undefined);
    expect(n).toContain("last 200 entries");
    expect(n).toContain("restart clears");
  });
  it("names the Secret and the server cap when persisted", () => {
    const n = auditRetentionNote({ mode: "secret", maxEntries: 150 });
    expect(n).toContain("last 150 entries");
    expect(n).toContain("Kubernetes Secret");
    expect(n).toContain("survives a restart");
  });
  it("flags read-only mode", () => {
    expect(auditRetentionNote({ mode: "file", maxEntries: 200, readOnly: true })).toContain("read-only");
  });
});
