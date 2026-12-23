import { defineConfig } from "@playwright/test";

import { WORKOS_URL } from "./tests/stack/config";

// `bun run test:roles` leaves the web app out, which it does not need.
const parts = process.env.TEST_STACK === "backend" ? "backend" : "";

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [[process.env.CI ? "dot" : "list"], ["./tests/report.ts"]],
  expect: { timeout: 10_000 },
  use: {
    actionTimeout: 10_000,
    // GitHub's runners come with Chrome, so CI downloads no browser.
    channel: process.env.CI ? "chrome" : undefined,
  },
  projects: [
    { name: "roles", testMatch: "roles/*.spec.ts" },
    {
      name: "flows",
      testMatch: "flows/*.spec.ts",
      // Each one drives up to three browsers.
      workers: 3,
      timeout: 60_000,
      // Only a browser can be unlucky. A role check that fails is a finding.
      retries: process.env.CI ? 1 : 0,
    },
  ],
  webServer: {
    command: `bun tests/stack/start.ts ${parts}`,
    url: `${WORKOS_URL}/test/ready`,
    // `bun run test:stack` in another terminal makes reruns immediate.
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    stdout: "pipe",
  },
});
