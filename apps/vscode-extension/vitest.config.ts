import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const home = mkdtempSync(join(tmpdir(), "envpilot-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    pool: "forks",
    include: ["src/**/*.test.ts"],
  },
});
