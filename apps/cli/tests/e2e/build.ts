import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { BINARY, CLI_DIR, CLIENT_ID, DIST, TEST_BINARY } from "./harness.js";

/** Builds the CLI once, the way it ships, for every test in this folder. */
export default function build(): void {
  const [program, ...args] = TEST_BINARY
    ? ["bun", "scripts/build-binary.ts", "--out", BINARY]
    : [join(CLI_DIR, "node_modules/.bin/tsup"), "--no-dts", "--out-dir", DIST];
  const { status, stdout, stderr } = spawnSync(program, args, {
    cwd: CLI_DIR,
    encoding: "utf8",
    env: {
      // Nothing from the caller's shell reaches the build.
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      WORKOS_CLIENT_ID: CLIENT_ID,
      NEXT_PUBLIC_CONVEX_URL: "",
      SENTRY_CLI_DSN: "",
    },
  });
  if (status !== 0) throw new Error(`CLI build failed:\n${stdout}${stderr}`);
}
