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

  it("treats a failed response as unknown (writes hidden) and does not cache it", async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error("down")));
    const bad = await loadCapabilities();
    expect(bad).toMatchObject({ known: false, readOnly: true });

    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 500 } as Response));
    expect((await loadCapabilities()).known).toBe(false);

    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ readOnly: false }) } as Response)
    );
    const good = await loadCapabilities();
    expect(good).toMatchObject({ known: true, readOnly: false });
  });
});
