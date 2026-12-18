import { defineConfig } from "@playwright/test";
// QA-only config (not part of `make verify`). Run against a live Licht server:
//   QA_PORT=18112 npx playwright test -c e2e-qa/pw.config.ts e2e-qa/writes.spec.ts
export default defineConfig({ testDir: ".", testMatch: "*.spec.ts", timeout: 90_000, workers: 1,
  use: { baseURL: `http://localhost:${process.env.QA_PORT ?? 18341}`, colorScheme: "light" } });
