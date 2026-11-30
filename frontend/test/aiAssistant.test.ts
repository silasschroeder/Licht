import { describe, it, expect, vi, beforeEach } from "vitest";
import { runAction } from "@/components/AIAssistant/AIAssistant";

// runAction is the safety-critical mapping: a model-proposed action must hit
// the correct existing endpoint and method (the same ones the drawer uses).
describe("AIAssistant runAction", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response)
    );
  });

  it("scale → POST /api/scale with replicas", async () => {
    await runAction({ op: "scale", kind: "Deployment", namespace: "default", name: "web", replicas: 3 });
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("/api/scale");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toMatchObject({ name: "web", replicas: 3 });
  });

  it("restart → POST /api/restart", async () => {
    await runAction({ op: "restart", kind: "Deployment", namespace: "default", name: "web" });
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("/api/restart");
    expect(init.method).toBe("POST");
  });

  it("delete → DELETE /api/resource with query params", async () => {
    await runAction({ op: "delete", kind: "Pod", namespace: "default", name: "web" });
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toContain("/api/resource?");
    expect(url).toContain("kind=Pod");
    expect(url).toContain("name=web");
    expect(init.method).toBe("DELETE");
  });

  it("apply → POST /api/resource with the yaml body", async () => {
    await runAction({ op: "apply", kind: "ConfigMap", namespace: "default", name: "cfg", yaml: "kind: ConfigMap" });
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("/api/resource");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("kind: ConfigMap");
  });
});
