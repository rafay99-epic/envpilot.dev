import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CONVEX_BACKEND_VERSION,
  CONVEX_SITE_PORT,
  CONVEX_URL,
  MCP_RESOURCE,
  WEB_URL,
  WORKOS_CLIENT_ID,
  WORKOS_URL,
} from "./config";
import { startWorkos } from "./workos";

/**
 * Boots everything the tests need on this machine: a fake WorkOS, an empty
 * local Convex running this checkout's functions, and a production build of
 * the web app. No secrets, no cloud, nothing shared with a dev setup.
 *
 *   bun tests/stack/start.ts            everything
 *   bun tests/stack/start.ts backend    without the web app (role tests)
 */

const WEB_DIR = path.resolve(import.meta.dirname, "../..");
const REPO = path.resolve(WEB_DIR, "../..");
const COPY = path.join(tmpdir(), "envpilot-test-stack");
const WITH_WEB = process.argv[2] !== "backend";
/** The fake WorkOS never looks at it; the app only needs it to be set. */
const PLACEHOLDER = "local-test";

const children: ChildProcess[] = [];
function stop(code: number): never {
  for (const { pid } of children) {
    try {
      // The whole group: bunx and the Convex CLI both start processes of
      // their own, which outlive a signal sent to the parent.
      if (pid) process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  process.exit(code);
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

/** Children get this environment only, so no real key can leak in. */
const BASE_ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  ...(process.env.CI && { CI: process.env.CI }),
};

/**
 * Next also reads the .env files, which on a dev machine hold real keys. An
 * empty value already in the environment wins over a file.
 */
function blankedDotenv(): Record<string, string> {
  const files = readdirSync(WEB_DIR)
    .filter((name) => name.startsWith(".env"))
    .map((name) => path.join(WEB_DIR, name));
  const names = [path.join(REPO, ".env.example"), ...files]
    // A dangling symlink is as good as no file.
    .filter((file) => existsSync(file))
    .flatMap((file) => [
      ...readFileSync(file, "utf8").matchAll(
        /^[#\s]*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm
      ),
    ]);
  return Object.fromEntries(names.map(([, name]) => [name, ""]));
}

const WEB_ENV: Record<string, string> = {
  ...blankedDotenv(),
  ...BASE_ENV,
  NEXT_DIST_DIR: ".next-test",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_CONVEX_URL: CONVEX_URL,
  NEXT_PUBLIC_APP_URL: WEB_URL,
  WORKOS_REDIRECT_URI: `${WEB_URL}/callback`,
  WORKOS_CLIENT_ID,
  WORKOS_API_KEY: PLACEHOLDER,
  WORKOS_COOKIE_PASSWORD: "local-test-cookie-password-32-characters",
  WORKOS_API_HOSTNAME: new URL(WORKOS_URL).hostname,
  WORKOS_API_PORT: new URL(WORKOS_URL).port,
  WORKOS_API_HTTPS: "false",
  MCP_OAUTH_ISSUER: WORKOS_URL,
  MCP_OAUTH_RESOURCE: MCP_RESOURCE,
};

type RunOptions = { cwd: string; env: Record<string, string> };

function launch(name: string, args: string[], options: RunOptions) {
  const child = spawn("bunx", args, {
    ...options,
    env: options.env as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  children.push(child);
  let output = "";
  const watchers: Array<() => void> = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      output += chunk;
      watchers.forEach((check) => check());
    });
  }
  const exited = new Promise<number>((resolve) =>
    child.on("exit", (code) => resolve(code ?? 1))
  );
  const fail = () => {
    console.error(`${name} failed:\n${output.slice(-4000)}`);
    return stop(1);
  };
  return {
    /** Resolves when the process ends well; anything else ends the stack. */
    done: async () => void ((await exited) === 0 || fail()),
    /** Resolves when `text` is printed; from then on an exit ends the stack. */
    until: (text: string) =>
      new Promise<void>((resolve) => {
        const check = () => output.includes(text) && resolve();
        watchers.push(check);
        check();
        void exited.then(fail);
      }),
  };
}

/**
 * Convex runs from a copy. The real functions name api.workos.com, and
 * pointing them elsewhere by configuration would put a switch for "where
 * secrets are sent" into production code. The copy keeps it out.
 */
function copyConvex(): void {
  rmSync(COPY, { recursive: true, force: true });
  mkdirSync(COPY);
  for (const name of ["convex", "convex.json", "package.json"]) {
    cpSync(path.join(REPO, name), path.join(COPY, name), { recursive: true });
  }
  symlinkSync(path.join(REPO, "node_modules"), path.join(COPY, "node_modules"));

  let redirected = 0;
  for (const file of readdirSync(path.join(COPY, "convex"), {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".ts")) continue;
    const full = path.join(COPY, "convex", file);
    const source = readFileSync(full, "utf8");
    // Convex refuses a push whose auth config names an unset variable, and a
    // variable cannot be set before the first push.
    const patched = (
      file === "auth.config.ts"
        ? source.replace(
            "process.env.WORKOS_CLIENT_ID ||",
            `"${WORKOS_CLIENT_ID}" ||`
          )
        : source
    ).replaceAll("https://api.workos.com", WORKOS_URL);
    if (patched !== source) {
      writeFileSync(full, patched);
      redirected += 1;
    }
  }
  if (redirected < 4) {
    throw new Error(
      "Expected auth config, vault, vault cleanup and user sync to call WorkOS. Did the address move?"
    );
  }
}

/** Calls an internal function with the local deployment's admin key. */
async function runInternal(name: string, args: object): Promise<void> {
  const config: { adminKey: string } = JSON.parse(
    readFileSync(path.join(COPY, ".convex/local/default/config.json"), "utf8")
  );
  const response = await fetch(new URL("/api/mutation", CONVEX_URL), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Convex ${config.adminKey}`,
    },
    body: JSON.stringify({ path: name, args, format: "json" }),
  });
  const result = (await response.json()) as {
    status: string;
    errorMessage?: string;
  };
  if (result.status !== "success") {
    throw new Error(`${name}: ${result.errorMessage ?? response.status}`);
  }
}

async function startConvex(): Promise<void> {
  copyConvex();
  const options = {
    cwd: COPY,
    env: { ...BASE_ENV, CONVEX_AGENT_MODE: "anonymous" },
  };
  await launch(
    "Convex",
    [
      "convex",
      "dev",
      "--local-backend-version",
      CONVEX_BACKEND_VERSION,
      "--local-cloud-port",
      new URL(CONVEX_URL).port,
      "--local-site-port",
      String(CONVEX_SITE_PORT),
      "--typecheck",
      "disable",
      "--codegen",
      "disable",
      "--tail-logs",
      "disable",
    ],
    options
  ).until("Convex functions ready!");

  writeFileSync(
    path.join(COPY, "stack.env"),
    Object.entries({
      WORKOS_API_KEY: PLACEHOLDER,
      WORKOS_CLIENT_ID,
      DISABLE_EMAILS: "true",
      VALUE_HASH_SECRET: "local-test",
      NEXT_PUBLIC_APP_URL: WEB_URL,
      MCP_OAUTH_ISSUER: WORKOS_URL,
      MCP_OAUTH_RESOURCE: MCP_RESOURCE,
    })
      .map(([name, value]) => `${name}=${value}`)
      .join("\n")
  );
  await launch(
    "Convex settings",
    ["convex", "env", "set", "--from-file", "stack.env"],
    options
  ).done();

  // Tier features read the two seeds before them.
  for (const name of [
    "seed-feature-registry",
    "seed-tier-definitions",
    "seed-tier-features",
    "seed-role-registry",
    "enable-role-environment-defaults",
  ]) {
    await runInternal("features/admin/migrations:run", { name });
  }
}

async function start(): Promise<void> {
  let ready = false;
  await startWorkos({
    ready: () => ready,
    makePro: (email) =>
      runInternal("features/admin/e2e:ensureE2EUserPro", { email }),
  });
  await Promise.all([
    startConvex(),
    WITH_WEB &&
      launch("Web build", ["next", "build"], {
        cwd: WEB_DIR,
        env: WEB_ENV,
      }).done(),
  ]);
  if (WITH_WEB) {
    await launch("Web", ["next", "start", "-p", new URL(WEB_URL).port], {
      cwd: WEB_DIR,
      env: WEB_ENV,
    }).until("Ready in");
  }
  ready = true;
  console.log(
    `Test stack ready.\n  Web     ${WITH_WEB ? WEB_URL : "off"}\n  Convex  ${CONVEX_URL}`
  );
}

// The children are detached, so a failed start has to stop them itself.
start().catch((error: unknown) => {
  console.error(error);
  stop(1);
});
