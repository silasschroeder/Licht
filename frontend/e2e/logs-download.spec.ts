import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { openView, openDrawer } from "./helpers";

// The on-screen log buffer is capped (~5000 lines); download must still deliver
// the whole log from the server. Uses a throwaway pod that prints 12000 lines.
const NS = "e2e-logspam";
const kubectl = (...args: string[]) =>
  execFileSync("kubectl", ["--context", "kind-licht-dev", ...args], { encoding: "utf8" });

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  // A previous run may still be terminating; wait it out before recreating.
  kubectl("delete", "namespace", NS, "--ignore-not-found", "--wait=true", "--timeout=90s");
  kubectl("create", "namespace", NS);
  kubectl(
    "run", "spam", "-n", NS, "--image=busybox:1.36", "--restart=Never", "--",
    "sh", "-c", "seq 1 12000; sleep 3600"
  );
  kubectl("wait", "-n", NS, "--for=condition=Ready", "pod/spam", "--timeout=90s");
});

test.afterAll(() => {
  try {
    kubectl("delete", "pod", "spam", "-n", NS, "--grace-period=0", "--force", "--ignore-not-found");
    kubectl("delete", "namespace", NS, "--wait=false");
  } catch {
    /* already gone */
  }
});

test("download saves the full 12k-line log even though the screen buffer is capped", async ({ page }) => {
  await openView(page, "Pods", NS);
  await openDrawer(page, /View YAML for spam/);
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.locator("select[aria-label='Tail lines']").selectOption("all");

  // The truncation note appears once the capped buffer drops lines.
  const note = page.getByTestId("log-truncated-note");
  await expect(note).toBeVisible({ timeout: 20_000 });
  await expect(note).toContainText("earlier lines are not shown");

  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("log-download").click(),
  ]);
  expect(file.suggestedFilename()).toBe("spam-spam.log");
  const lines = readFileSync((await file.path())!, "utf8").trimEnd().split("\n");
  expect(lines.length).toBe(12000);
  expect(lines[0]).toBe("1");
  expect(lines[11999]).toBe("12000");
});
