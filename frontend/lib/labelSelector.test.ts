import { describe, it, expect } from "vitest";
import { parseLabelSelector } from "./labelSelector";

const ok = (s: string) => {
  const r = parseLabelSelector(s);
  if (!r.ok) throw new Error(`${s}: ${r.error}`);
  return r.requirements;
};
const bad = (s: string) => {
  const r = parseLabelSelector(s);
  expect(r.ok, s).toBe(false);
  return r.ok ? "" : r.error;
};

describe("parseLabelSelector", () => {
  it("accepts the empty selector", () => {
    expect(ok("")).toEqual([]);
    expect(ok("   ")).toEqual([]);
  });

  it("parses equality and inequality, combined with commas", () => {
    expect(ok("app=web,tier!=db")).toEqual([
      { key: "app", op: "=", values: ["web"] },
      { key: "tier", op: "!=", values: ["db"] },
    ]);
    expect(ok("app==web")[0]).toEqual({ key: "app", op: "=", values: ["web"] });
    expect(ok("app = web")[0].values).toEqual(["web"]);
  });

  it("parses set-based requirements, commas inside parens do not split", () => {
    expect(ok("env in (a,b),tier notin (x)")).toEqual([
      { key: "env", op: "in", values: ["a", "b"] },
      { key: "tier", op: "notin", values: ["x"] },
    ]);
    expect(ok("env in ( a , b )")[0].values).toEqual(["a", "b"]);
  });

  it("parses existence and non-existence", () => {
    expect(ok("!key")).toEqual([{ key: "key", op: "notexists", values: [] }]);
    expect(ok("key")).toEqual([{ key: "key", op: "exists", values: [] }]);
    expect(ok("app.kubernetes.io/name=x")[0].key).toBe("app.kubernetes.io/name");
  });

  it("parses numeric comparisons and rejects non-integers", () => {
    expect(ok("replicas>3")[0]).toEqual({ key: "replicas", op: ">", values: ["3"] });
    expect(bad("replicas>x")).toMatch(/integer/);
  });

  it("allows an empty value like kubectl", () => {
    expect(ok("app=")[0].values).toEqual([""]);
  });

  it("rejects malformed selectors with a reason", () => {
    expect(bad("app=web,,")).toMatch(/empty/);
    expect(bad("env in (a,b")).toMatch(/parenthes/);
    expect(bad("env in a,b")).toBeTruthy();
    expect(bad("env in ()")).toMatch(/at least one/);
    expect(bad("=x")).toMatch(/key/);
    expect(bad("a b c")).toBeTruthy();
    expect(bad("bad key=1")).toBeTruthy();
    expect(bad("app=-x")).toMatch(/value/);
    expect(bad("a".repeat(64) + "=x")).toMatch(/key/);
    expect(bad("x".repeat(1100))).toMatch(/long/);
  });
});
