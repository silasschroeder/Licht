import { describe, it, expect, vi, beforeEach } from "vitest";
import { loadCapabilities, resetCapabilitiesCache } from "@/hooks/useCapabilities";

describe("loadCapabilities", () => {
  beforeEach(() => resetCapabilitiesCache());

  it("returns server flags and caches the response", async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ readOnly: true, ai: true }) } as Response)
    );
    const a = await loadCapabilities();
    const b = await loadCapabilities();
    expect(a).toMatchObject({ readOnly: true, ai: true, metrics: false });
    expect(b).toBe(a);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("falls back to writable defaults when the endpoint fails", async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error("down")));
    expect((await loadCapabilities()).readOnly).toBe(false);
  });
});
