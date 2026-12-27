import { readFileSync } from "node:fs";

const { version } = JSON.parse(
  readFileSync(new URL("package.json", import.meta.url), "utf8")
) as { version: string };

/** Baked into every build, npm package and binary alike. */
export const buildValues = {
  __CLI_VERSION__: JSON.stringify(version),
  __CLI_SENTRY_DSN__: JSON.stringify(process.env.SENTRY_CLI_DSN || ""),
  __WORKOS_CLIENT_ID__: JSON.stringify(process.env.WORKOS_CLIENT_ID || ""),
  __CONVEX_URL__: JSON.stringify(process.env.NEXT_PUBLIC_CONVEX_URL || ""),
};
