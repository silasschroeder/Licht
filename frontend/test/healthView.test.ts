import { describe, it, expect } from "vitest";
import { topBy } from "@/components/HealthView/HealthView";

describe("HealthView topBy", () => {
  const items = {
    "pod-a": { cpu: "50m", memory: "100Mi" },
    "pod-b": { cpu: "2", memory: "1Gi" },
    "pod-c": { cpu: "500m", memory: "256Mi" },
  };

  it("ranks by CPU descending with unit parsing (2 cores > 500m > 50m)", () => {
    const top = topBy(items, "cpu", 3);
    expect(top.map((r) => r.name)).toEqual(["pod-b", "pod-c", "pod-a"]);
  });

  it("ranks by memory descending (1Gi > 256Mi > 100Mi)", () => {
    const top = topBy(items, "memory", 3);
    expect(top.map((r) => r.name)).toEqual(["pod-b", "pod-c", "pod-a"]);
  });

  it("respects the limit", () => {
    expect(topBy(items, "cpu", 1)).toHaveLength(1);
  });
});
