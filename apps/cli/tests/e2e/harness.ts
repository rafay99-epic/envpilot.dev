import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const CLI_DIR = join(import.meta.dirname, "../..");
/** Inside node_modules, so the build finds its dependencies. */
export const DIST = join(CLI_DIR, "node_modules/.cache/cli-e2e");
export const CLIENT_ID = "client_test";
/** A busy CI runner needs up to 20 s to start a CLI. A hang never ends. */
const HANG_MS = 60_000;
/** `bun run test:binary` runs these tests on the single-file build. */
export const TEST_BINARY = Boolean(process.env.TEST_BINARY);
export const BINARY = join(DIST, "envpilot");
const CLI: [string, ...string[]] = TEST_BINARY
  ? [BINARY]
  : [
      process.execPath,
      "--import",
      pathToFileURL(join(import.meta.dirname, "route-workos.mjs")).href,
      join(DIST, "index.js"),
    ];

const jwt = (secondsLeft: number): string =>
  [
    { alg: "none" },
    { sub: "user_1", exp: Math.floor(Date.now() / 1000) + secondsLeft },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .concat("signature")
    .join(".");

export const ORGS = [
  { _id: "org_acme", name: "Acme", slug: "acme", role: "admin", tier: "pro" },
  { _id: "org_beta", name: "Beta", slug: "beta", role: "admin", tier: "pro" },
];
export const PROJECTS = [
  { _id: "prj_web", name: "Web", slug: "web", organizationId: "org_acme" },
  { _id: "prj_api", name: "Api", slug: "api", organizationId: "org_acme" },
];

type Answer = (args: Record<string, unknown>) => unknown;

export type Result = {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The CLI was still running at the limit, which is a hang. */
  hung: boolean;
};

export type Sandbox = AsyncDisposable & {
  dir: string;
  answers: Record<string, Answer>;
  /** Parts of the backend that start an answer and never finish it. */
  stalls: { version: boolean; convex: boolean };
  /** `busy` answers 503. `refreshes` counts the attempts. */
  workos: { down: boolean; busy: boolean; refreshes: number };
  link(entry?: Record<string, unknown>): void;
  /** Makes the next command refresh the session first. */
  expireToken(): void;
  /** WorkOS refuses the saved session from now on, as when it ran out. */
  endSession(): void;
  config(): Record<string, unknown>;
  accounts(): Record<string, { refreshToken: string }>;
  run(
    args: string[],
    options?: {
      stdin?: "closed" | "open";
      env?: Record<string, string>;
      /** Acts as a person: when the text shows up, the keys are typed. */
      person?: Array<[text: string, keys: string]>;
    }
  ): Promise<Result>;
};

/** A signed-in CLI with its own config, project folder and backend. */
export async function sandbox({
  tokenLeft = 3600,
  active,
  versions,
}: {
  tokenLeft?: number;
  active?: { organization: string; project: string };
  versions?: { cli: string; minCli: string };
} = {}): Promise<Sandbox> {
  const root = mkdtempSync(join(tmpdir(), "envpilot-e2e-"));
  const dir = join(root, "project");
  const configDir = join(root, "config");
  mkdirSync(join(dir, ".git"), { recursive: true });
  mkdirSync(configDir);
  // Signing in opens a browser. Not in a test.
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }

  const stalls = { version: false, convex: false };
  const answers: Record<string, Answer> = {
    "features/organizations/queries:listForUser": () => ORGS,
    "features/projects/queries:listWithStats": () => PROJECTS,
    "features/featureRegistry/queries:getResolvedFeaturesBatch": () => [],
    "features/projects/queries:getById": ({ projectId }) =>
      PROJECTS.find(({ _id }) => _id === projectId),
    "features/organizations/queries:getMembership": () => ({ role: "admin" }),
    "features/auth/queries:resolveLegacyRoles": () => ({
      role: "owner",
      assigned: true,
      capabilities: { "project.variables.create": true },
    }),
  };

  // Like WorkOS: a refresh token works once, and answering takes a moment.
  const workos = { down: false, busy: false, refreshes: 0 };
  let current = "refresh-0";
  let issued = 0;
  const server: Server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url?.startsWith("/user_management/") && workos.down) {
      return void req.socket.destroy();
    }
    if (req.url === "/user_management/authorize/device") {
      return send(200, {
        device_code: "device",
        user_code: "ABCD",
        verification_uri: url,
        verification_uri_complete: url,
        interval: 0.01,
      });
    }
    if (req.url === "/user_management/authenticate") {
      const form = new URLSearchParams(body);
      if (form.get("device_code")) {
        current = `refresh-${++issued}`;
        return send(200, {
          access_token: jwt(3600),
          refresh_token: current,
          user: { id: "user_1", email: "sam@example.com" },
        });
      }
      workos.refreshes++;
      if (workos.busy) return send(503, {});
      const token = form.get("refresh_token");
      if (token !== current) return send(400, { error: "invalid_grant" });
      current = `refresh-${++issued}`;
      const refresh_token = current;
      return setTimeout(
        () => send(200, { access_token: jwt(3600), refresh_token }),
        300
      );
    }
    if (req.url === "/api/version" && versions) return send(200, versions);
    if (req.url === "/api/version") {
      return stalls.version
        ? void res.writeHead(503).write("{")
        : send(404, {});
    }
    if (!req.url?.startsWith("/api/") || !body) return send(404, {});
    const { path, args } = JSON.parse(body) as {
      path: string;
      args: [Record<string, unknown>];
    };
    if (stalls.convex) return void res.writeHead(200).write("{");
    try {
      const value = answers[path]?.(args[0]) ?? null;
      send(200, { status: "success", value });
    } catch (error) {
      const { message, data } = error as Error & { data?: unknown };
      send(200, { status: "error", errorMessage: message, errorData: data });
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const configPath = join(configDir, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      apiUrl: url,
      activeAccountId: "user_1",
      accounts: {
        user_1: {
          id: "user_1",
          user: { id: "user_1", email: "sam@example.com", name: "Sam" },
          activeOrganizationId: active?.organization,
          activeProjectId: active?.project,
          accessToken: jwt(tokenLeft),
          refreshToken: current,
          role: "owner",
        },
      },
    })
  );

  return {
    dir,
    answers,
    stalls,
    workos,
    expireToken: () => {
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      config.accounts.user_1.accessToken = jwt(0);
      writeFileSync(configPath, JSON.stringify(config));
    },
    link: (entry = {}) =>
      writeFileSync(
        join(dir, ".envpilot"),
        JSON.stringify({
          version: 1,
          activeProjectId: "prj_web",
          projects: [
            {
              projectId: "prj_web",
              organizationId: "org_acme",
              projectName: "Web",
              organizationName: "Acme",
              environment: "development",
              ...entry,
            },
          ],
        })
      ),
    endSession: () => {
      current = "";
    },
    config: () => JSON.parse(readFileSync(configPath, "utf8")),
    accounts: () => JSON.parse(readFileSync(configPath, "utf8")).accounts,
    run: (args, { stdin = "closed", env = {}, person } = {}) =>
      new Promise((resolve) => {
        const [program, ...script] = CLI;
        const child = spawn(program, [...script, ...args], {
          cwd: dir,
          stdio: [
            stdin === "open" || person ? "pipe" : "ignore",
            "pipe",
            "pipe",
          ],
          env: {
            // Only what the system ships, so a binary that needs Node fails.
            PATH: `${bin}:${TEST_BINARY ? "/usr/bin:/bin" : process.env.PATH}`,
            HOME: root,
            ENVPILOT_CONFIG_DIR: configDir,
            NEXT_PUBLIC_CONVEX_URL: url,
            ...(person ? { FAKE_TERMINAL: "1" } : {}),
            ...env,
          },
        });
        let stdout = "";
        let stderr = "";
        let hung = false;
        const waiting = [...(person ?? [])];
        let seen = 0;
        child.stdout?.on("data", (chunk) => {
          stdout += chunk;
          if (!waiting[0] || !stdout.slice(seen).includes(waiting[0][0]))
            return;
          seen = stdout.length;
          child.stdin?.write(waiting.shift()![1]);
        });
        child.stderr?.on("data", (chunk) => (stderr += chunk));
        const limit = setTimeout(() => {
          hung = true;
          child.kill("SIGKILL");
        }, HANG_MS);
        child.on("close", (code) => {
          clearTimeout(limit);
          resolve({ code, stdout, stderr, hung });
        });
      }),
    [Symbol.asyncDispose]: async () => {
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
