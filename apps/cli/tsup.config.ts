import { defineConfig } from "tsup";
import { buildValues } from "./build-values.js";

export default defineConfig({
  entry: ["src/index.tsx"],
  // Private workspace packages: npm users cannot install them.
  noExternal: [/^@envpilot\//],
  format: ["esm"],
  dts: true,
  clean: true,
  define: buildValues,
});
