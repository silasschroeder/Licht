import { describe, it, expect } from "vitest";
import { compileLogFilter, segmentLine } from "./logFilter";

const f = (text: string, regex = false, caseSensitive = false) =>
  compileLogFilter({ text, regex, caseSensitive });

describe("compileLogFilter", () => {
  it("passes everything for an empty pattern", () => {
    const c = f("");
    expect(c.inactive).toBe(true);
    expect(c.matches("anything")).toBe(true);
    expect(c.ranges("anything")).toEqual([]);
  });

  it("plain text is case-insensitive by default and escapes regex chars", () => {
    expect(f("error").matches("an ERROR happened")).toBe(true);
    expect(f("a.c").matches("abc")).toBe(false);
    expect(f("a.c").matches("a.c")).toBe(true);
    expect(f("(x)").matches("call (x)")).toBe(true);
  });

  it("honours the case toggle", () => {
    expect(f("error", false, true).matches("ERROR")).toBe(false);
    expect(f("ERROR", false, true).matches("ERROR")).toBe(true);
  });

  it("regex mode interprets the pattern", () => {
    expect(f("err(or)?\\s\\d+", true).matches("Error 42")).toBe(true);
    expect(f("^GET", true).matches("POST /")).toBe(false);
  });

  it("flags an invalid regex but keeps every line visible", () => {
    const c = f("(", true);
    expect(c.error).toBeTruthy();
    expect(c.matches("line")).toBe(true);
  });

  it("returns all non-overlapping match ranges, repeatedly callable", () => {
    const c = f("ab");
    expect(c.ranges("ab xab ab")).toEqual([[0, 2], [4, 6], [7, 9]]);
    expect(c.ranges("ab xab ab")).toEqual([[0, 2], [4, 6], [7, 9]]);
    expect(c.matches("zab")).toBe(true);
    expect(c.matches("zab")).toBe(true);
  });

  it("skips zero-width matches without looping", () => {
    expect(f("^", true).ranges("abc")).toEqual([]);
    expect(f("x*", true).ranges("axxb")).toEqual([[1, 3]]);
  });
});

describe("segmentLine", () => {
  it("splits into plain and hit segments", () => {
    expect(segmentLine("a-ERR-b", [[2, 5]])).toEqual([
      { text: "a-", hit: false },
      { text: "ERR", hit: true },
      { text: "-b", hit: false },
    ]);
  });
  it("returns the whole line when there are no ranges", () => {
    expect(segmentLine("abc", [])).toEqual([{ text: "abc", hit: false }]);
  });
});
