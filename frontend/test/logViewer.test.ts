import { describe, it, expect } from "vitest";
import { logDownloadUrl, logParams } from "@/components/ResourceDrawer/LogViewer";

describe("log download url", () => {
  it("carries the same options as the stream plus download=1 and never depends on the screen buffer", () => {
    const o = { namespace: "shop", name: "web-1", container: "app", previous: true, timestamps: true, since: "15m", tail: "all" };
    const u = new URL(logDownloadUrl(o), "http://x");
    expect(u.pathname).toBe("/api/pods/logs");
    const p = u.searchParams;
    expect(p.get("download")).toBe("1");
    for (const [k, v] of Object.entries({ namespace: "shop", name: "web-1", container: "app", previous: "true", timestamps: "true", since: "15m", tail: "all" })) {
      expect(p.get(k)).toBe(v);
    }
    expect(logParams(o).has("download")).toBe(false);
  });

  it("omits defaults", () => {
    const p = new URL(logDownloadUrl({ namespace: "a", name: "b", since: "all", tail: "500" }), "http://x").searchParams;
    expect(p.has("since")).toBe(false);
    expect(p.has("previous")).toBe(false);
    expect(p.get("tail")).toBe("500");
  });
});
