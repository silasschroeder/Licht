export type TemplateKind =
  | "Deployment"
  | "Service"
  | "Ingress"
  | "ConfigMap"
  | "Secret"
  | "Namespace";

export const TEMPLATE_KINDS: TemplateKind[] = [
  "Deployment",
  "Service",
  "Ingress",
  "ConfigMap",
  "Secret",
  "Namespace",
];

export type FieldType = "text" | "number" | "select";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  placeholder?: string;
}

export type FormState = Record<string, string>;

interface Template {
  namespaced: boolean;
  fields: FieldDef[];
  defaultForm: (ns: string) => FormState;
  formToManifest: (form: FormState) => Record<string, unknown>;
}

const nameField: FieldDef = {
  key: "name",
  label: "Name",
  type: "text",
  placeholder: "my-resource",
};
const nsField: FieldDef = {
  key: "namespace",
  label: "Namespace",
  type: "text",
  placeholder: "default",
};

function meta(form: FormState, namespaced: boolean): Record<string, unknown> {
  const m: Record<string, unknown> = { name: form.name };
  if (namespaced && form.namespace) m.namespace = form.namespace;
  return m;
}

export const TEMPLATES: Record<TemplateKind, Template> = {
  Deployment: {
    namespaced: true,
    fields: [
      nameField,
      nsField,
      { key: "image", label: "Image", type: "text", placeholder: "nginx:latest" },
      { key: "replicas", label: "Replicas", type: "number" },
      { key: "containerPort", label: "Container port", type: "number" },
    ],
    defaultForm: (ns) => ({
      name: "deployment-sample",
      namespace: ns,
      image: "nginx:latest",
      replicas: "1",
      containerPort: "80",
    }),
    formToManifest: (form) => ({
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: meta(form, true),
      spec: {
        replicas: Number(form.replicas) || 1,
        selector: { matchLabels: { app: form.name } },
        template: {
          metadata: { labels: { app: form.name } },
          spec: {
            containers: [
              {
                name: form.name,
                image: form.image,
                ports: [{ containerPort: Number(form.containerPort) || 80 }],
              },
            ],
          },
        },
      },
    }),
  },

  Service: {
    namespaced: true,
    fields: [
      nameField,
      nsField,
      { key: "type", label: "Type", type: "select", options: ["ClusterIP", "NodePort", "LoadBalancer"] },
      { key: "port", label: "Port", type: "number" },
      { key: "targetPort", label: "Target port", type: "number" },
      { key: "selector", label: "Selector app", type: "text", placeholder: "my-app" },
    ],
    defaultForm: (ns) => ({
      name: "service-sample",
      namespace: ns,
      type: "ClusterIP",
      port: "80",
      targetPort: "80",
      selector: "service-sample",
    }),
    formToManifest: (form) => ({
      apiVersion: "v1",
      kind: "Service",
      metadata: meta(form, true),
      spec: {
        type: form.type || "ClusterIP",
        selector: { app: form.selector },
        ports: [
          {
            port: Number(form.port) || 80,
            targetPort: Number(form.targetPort) || 80,
          },
        ],
      },
    }),
  },

  Ingress: {
    namespaced: true,
    fields: [
      nameField,
      nsField,
      { key: "host", label: "Host", type: "text", placeholder: "example.com" },
      { key: "path", label: "Path", type: "text", placeholder: "/" },
      { key: "serviceName", label: "Backend service", type: "text", placeholder: "my-service" },
      { key: "servicePort", label: "Backend port", type: "number" },
    ],
    defaultForm: (ns) => ({
      name: "ingress-sample",
      namespace: ns,
      host: "example.com",
      path: "/",
      serviceName: "service-sample",
      servicePort: "80",
    }),
    formToManifest: (form) => ({
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: meta(form, true),
      spec: {
        rules: [
          {
            host: form.host,
            http: {
              paths: [
                {
                  path: form.path || "/",
                  pathType: "Prefix",
                  backend: {
                    service: {
                      name: form.serviceName,
                      port: { number: Number(form.servicePort) || 80 },
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    }),
  },

  ConfigMap: {
    namespaced: true,
    fields: [
      nameField,
      nsField,
      { key: "key", label: "Key", type: "text", placeholder: "config.key" },
      { key: "value", label: "Value", type: "text", placeholder: "value" },
    ],
    defaultForm: (ns) => ({
      name: "configmap-sample",
      namespace: ns,
      key: "key",
      value: "value",
    }),
    formToManifest: (form) => ({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: meta(form, true),
      data: { [form.key || "key"]: form.value || "" },
    }),
  },

  Secret: {
    namespaced: true,
    fields: [
      nameField,
      nsField,
      { key: "key", label: "Key", type: "text", placeholder: "password" },
      { key: "value", label: "Value", type: "text", placeholder: "s3cr3t" },
    ],
    defaultForm: (ns) => ({
      name: "secret-sample",
      namespace: ns,
      key: "password",
      value: "",
    }),
    formToManifest: (form) => ({
      apiVersion: "v1",
      kind: "Secret",
      type: "Opaque",
      metadata: meta(form, true),
      stringData: { [form.key || "key"]: form.value || "" },
    }),
  },

  Namespace: {
    namespaced: false,
    fields: [nameField],
    defaultForm: () => ({ name: "namespace-sample" }),
    formToManifest: (form) => ({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: { name: form.name },
    }),
  },
};

// Minimal YAML emitter for plain manifest objects (maps, arrays, strings,
// numbers, booleans). Not a general YAML serializer — it only handles the
// shapes the templates above produce, so we avoid pulling in a yaml dependency.
function needsQuote(s: string): boolean {
  if (s === "") return true;
  // Quote strings that YAML could misread as another type or that use special chars.
  return /^[\s]|[\s]$/.test(s) || /[:#{}\[\],&*!|>'"%@`]/.test(s) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(s) ||
    /^[-+]?\d/.test(s);
}

function scalar(v: unknown): string {
  if (typeof v === "string") return needsQuote(v) ? JSON.stringify(v) : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null || v === undefined) return "null";
  return JSON.stringify(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function emit(value: unknown, indent: number): string {
  const pad = "  ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}[]\n`;
    return value
      .map((item) => {
        if (isPlainObject(item) || Array.isArray(item)) {
          const inner = emit(item, indent + 1);
          // Hang the first key of the block onto the "- " marker.
          return `${pad}-\n${inner}`;
        }
        return `${pad}- ${scalar(item)}\n`;
      })
      .join("");
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return `${pad}{}\n`;
    return keys
      .map((k) => {
        const v = value[k];
        if (isPlainObject(v) || Array.isArray(v)) {
          const inner = emit(v, indent + 1);
          return `${pad}${k}:\n${inner}`;
        }
        return `${pad}${k}: ${scalar(v)}\n`;
      })
      .join("");
  }
  return `${pad}${scalar(value)}\n`;
}

export function manifestToYaml(manifest: Record<string, unknown>): string {
  return emit(manifest, 0);
}

export function formToYaml(kind: TemplateKind, form: FormState): string {
  return manifestToYaml(TEMPLATES[kind].formToManifest(form));
}
