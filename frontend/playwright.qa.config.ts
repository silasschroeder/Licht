import { defineConfig } from "@playwright/test";
// QA-only: no webServer. Needs QA_RW (writable) and QA_RO (READ_ONLY=true) servers already running.
export default defineConfig({
  testDir: "./e2e-qa", timeout: 60_000, retries: 0, workers: 1,
  use: { baseURL: process.env.QA_RW || "http://localhost:8086" },
});
