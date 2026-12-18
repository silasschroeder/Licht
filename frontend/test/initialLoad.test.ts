import { describe, it, expect, vi } from "vitest";
import { loadInitial } from "@/lib/initialLoad";

const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as Response;
const status = (code: number) => ({ ok: false, status: code, json: () => Promise.resolve({}) }) as Response;

const endpoints = {
  pods: "/api/pods",
  roles: "/api/roles",
  clusterRoles: "/api/clusterroles",
};

describe("loadInitial", () => {
  it("fails soft on a 403 for optional RBAC kinds and reports them", async () => {
    const f = vi.fn((url: string) =>
      Promise.resolve(url.includes("role") ? status(403) : ok([{ name: "p" }]))
    );
    const r = await loadInitial(endpoints, f as unknown as typeof fetch);
    expect(r.data.pods).toEqual([{ name: "p" }]);
    expect(r.data.roles).toEqual([]);
    expect(r.data.clusterRoles).toEqual([]);
    expect(r.unavailable).toEqual({ roles: 403, clusterRoles: 403 });
  });

  it("fails soft on a network error for optional kinds", async () => {
    const f = vi.fn((url: string) =>
      url.includes("roles") ? Promise.reject(new Error("net")) : Promise.resolve(ok([]))
    );
    const r = await loadInitial(endpoints, f as unknown as typeof fetch);
    expect(r.unavailable.roles).toBe(0);
  });

  it("still rejects when a core kind fails", async () => {
    const f = vi.fn((url: string) => Promise.resolve(url.includes("pods") ? status(403) : ok([])));
    await expect(loadInitial(endpoints, f as unknown as typeof fetch)).rejects.toThrow("Failed pods (403)");
  });
});
