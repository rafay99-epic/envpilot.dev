/**
 * Builds the CLI as one file that needs no Node.js.
 *
 *   bun scripts/build-binary.ts                 this machine, into binaries/
 *   bun scripts/build-binary.ts --all           every platform we ship
 *   bun scripts/build-binary.ts --out <file>    this machine, to <file>
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildValues } from "../build-values.js";

const CLI_DIR = join(import.meta.dir, "..");

/** Release name to Bun target. Baseline x64 also runs on older processors. */
const TARGETS = {
  "envpilot-darwin-arm64": "bun-darwin-arm64",
  "envpilot-darwin-x64": "bun-darwin-x64-baseline",
  "envpilot-linux-arm64": "bun-linux-arm64",
  "envpilot-linux-x64": "bun-linux-x64-baseline",
  "envpilot-windows-x64": "bun-windows-x64-baseline",
} as const;

async function build(
  outfile: string,
  target?: (typeof TARGETS)[keyof typeof TARGETS]
): Promise<void> {
  await Bun.build({
    entrypoints: [join(CLI_DIR, "src/index.tsx")],
    minify: true,
    define: { ...buildValues, __CLI_BINARY__: "true" },
    compile: {
      outfile,
      ...(target && { target }),
      // Bun reads both from the current folder. A repo's .env must never
      // configure the CLI, and its bunfig.toml can run code.
      autoloadDotenv: false,
      autoloadBunfig: false,
    },
    plugins: [
      {
        // Ink only loads it when DEV is set, but the bundler wants it to exist.
        name: "no-ink-devtools",
        setup(builder) {
          builder.onResolve({ filter: /^react-devtools-core$/ }, () => ({
            path: "none",
            namespace: "no-ink-devtools",
          }));
          builder.onLoad(
            { filter: /.*/, namespace: "no-ink-devtools" },
            () => ({ contents: "export default {}", loader: "js" })
          );
        },
      },
    ],
  });
  console.log(`built ${outfile}`);
}

const [flag, value] = process.argv.slice(2);
const binaries = join(CLI_DIR, "binaries");
mkdirSync(binaries, { recursive: true });

if (flag === "--all") {
  for (const [name, target] of Object.entries(TARGETS)) {
    await build(join(binaries, name, "envpilot"), target);
  }
} else {
  await build(flag === "--out" && value ? value : join(binaries, "envpilot"));
}
