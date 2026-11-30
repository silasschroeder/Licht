import { describe, it, expect } from "vitest";
import {
  TEMPLATES,
  manifestToYaml,
  formToYaml,
} from "@/components/CreateResource/templates";

describe("formToManifest", () => {
  it("builds a Deployment from default form", () => {
    const form = TEMPLATES.Deployment.defaultForm("default");
    const m = TEMPLATES.Deployment.formToManifest(form) as any;
    expect(m.apiVersion).toBe("apps/v1");
    expect(m.kind).toBe("Deployment");
    expect(m.metadata.name).toBe("deployment-sample");
    expect(m.metadata.namespace).toBe("default");
    expect(m.spec.replicas).toBe(1);
    expect(m.spec.template.spec.containers[0].image).toBe("nginx:latest");
    expect(m.spec.selector.matchLabels.app).toBe("deployment-sample");
  });

  it("builds an Ingress with networking.k8s.io apiVersion and nested backend", () => {
    const form = TEMPLATES.Ingress.defaultForm("web");
    const m = TEMPLATES.Ingress.formToManifest(form) as any;
    expect(m.apiVersion).toBe("networking.k8s.io/v1");
    expect(m.metadata.namespace).toBe("web");
    const path = m.spec.rules[0].http.paths[0];
    expect(path.pathType).toBe("Prefix");
    expect(path.backend.service.port.number).toBe(80);
  });

  it("omits namespace for cluster-scoped Namespace", () => {
    const m = TEMPLATES.Namespace.formToManifest({ name: "team-a" }) as any;
    expect(m.metadata.name).toBe("team-a");
    expect(m.metadata.namespace).toBeUndefined();
  });
});

describe("manifestToYaml", () => {
  it("emits nested maps and arrays with correct indentation", () => {
    const yaml = manifestToYaml({
      kind: "ConfigMap",
      metadata: { name: "cm" },
      data: { key: "value" },
    });
    expect(yaml).toContain("kind: ConfigMap\n");
    expect(yaml).toContain("metadata:\n  name: cm\n");
    expect(yaml).toContain("data:\n  key: value\n");
  });

  it("quotes strings that could be misread as other YAML types", () => {
    const yaml = manifestToYaml({ a: "true", b: "123", c: "ok" });
    expect(yaml).toContain('a: "true"');
    expect(yaml).toContain('b: "123"');
    expect(yaml).toContain("c: ok");
  });

  it("round-trips a Deployment to multi-line YAML", () => {
    const form = TEMPLATES.Deployment.defaultForm("default");
    const yaml = formToYaml("Deployment", form);
    expect(yaml).toContain("apiVersion: apps/v1");
    expect(yaml).toContain("containers:\n");
    expect(yaml).toContain("containerPort: 80");
  });
});
