import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    globalSetup: "tests/e2e/build.ts",
    testTimeout: 180_000,
    // Each end-to-end test starts whole CLIs, which small runners queue up.
    maxConcurrency: 3,
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
  },
});
