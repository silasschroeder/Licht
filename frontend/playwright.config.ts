import { defineConfig } from "@playwright/test";

// Serves the static export through the real Go backend against the licht-dev kind cluster.
// Build first (`npm run build`); `make verify` does this.
const PORT = process.env.E2E_PORT || "18080";
const RO_PORT = String(Number(PORT) + 1);

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 1, // 10k-pod shared kind cluster: one retry; flaky specs are still listed as "flaky" in the report
  workers: 1, // perf.spec measures timing/fps; never share the machine with other specs
  use: { baseURL: `http://localhost:${PORT}`, colorScheme: "dark" },
  webServer: [
    {
      command: `cd ../go && go build -o ../bin/licht . && cd .. && KUBE_CONTEXT=kind-licht-dev FRONTEND_DIR=frontend/out API_PORT=${PORT} AI_PROVIDER=mock AUDIT_LOG=$(mktemp -t licht-e2e-audit) ./bin/licht`,
      url: `http://localhost:${PORT}/api/namespaces`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // Second instance in read-only mode (PORT+1) for e2e/readonly.spec.ts.
      command: `cd ../go && go build -o ../bin/licht-ro . && cd .. && KUBE_CONTEXT=kind-licht-dev READ_ONLY=true FRONTEND_DIR=frontend/out API_PORT=${RO_PORT} ./bin/licht-ro`,
      url: `http://localhost:${RO_PORT}/api/capabilities`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
