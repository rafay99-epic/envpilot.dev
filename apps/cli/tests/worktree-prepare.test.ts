import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { listVariables, signedIn } = vi.hoisted(() => ({
  listVariables: vi.fn(),
  signedIn: vi.fn(() => true),
}));
vi.mock("../src/lib/api.js", async (original) => ({
  ...(await original<object>()),
  createAPIClient: () => ({ listVariables }),
}));
vi.mock("../src/lib/config.js", async (original) => ({
  ...(await original<object>()),
  isAuthenticated: signedIn,
}));

import { prepareWorktree } from "../src/commands/hook.js";
import { writeProjectConfigV2 } from "../src/lib/project-config.js";

let main: string;
let tree: string;
let said: string[];

const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: main, stdio: "pipe" }
  );
const link = (
  ...entries: [
    id: string,
    environment: "development" | "staging" | "production",
  ][]
) =>
  writeProjectConfigV2(
    {
      version: 1,
      activeProjectId: entries[0][0],
      projects: entries.map(([projectId, environment]) => ({
        projectId,
        organizationId: "org",
        projectName: projectId,
        organizationName: "Org",
        environment,
      })),
    },
    main
  );
const reply = (role: string, values: Record<string, string>) => ({
  variables: Object.entries(values).map(([key, value]) => ({ key, value })),
  meta: { unifiedRole: role, hasWriteAccess: role === "owner", assigned: true },
  decryptionFailures: [] as string[],
});
const env = (name: string) => join(tree, name);

beforeEach(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "envpilot-prep-")));
  main = join(base, "main");
  tree = join(base, "tree");
  mkdirSync(main);
  git("init", "-q");
  writeFileSync(join(main, ".gitignore"), ".envpilot\n.env*\n");
  git("add", ".gitignore");
  git("commit", "-qm", "a");
  git("worktree", "add", "-q", tree);
  said = [];
  vi.spyOn(console, "error").mockImplementation((line) =>
    said.push(String(line))
  );
  signedIn.mockReturnValue(true);
  listVariables.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(join(main, ".."), { recursive: true, force: true });
});

it("writes a private file and never prints a value", async () => {
  link(["app", "development"]);
  listVariables.mockResolvedValue(reply("owner", { TOKEN: "s3cret" }));
  await prepareWorktree(tree, main);
  expect(readFileSync(env(".env.local"), "utf-8")).toContain("TOKEN=s3cret");
  expect(statSync(env(".env.local")).mode & 0o777).toBe(0o600);
  expect(said.join()).toContain("1 variable from app");
  expect(said.join()).not.toContain("s3cret");
});

it("never asks for production", async () => {
  link(["app", "production"]);
  await prepareWorktree(tree, main);
  expect(listVariables).not.toHaveBeenCalled();
});

it("leaves an existing file and an unignored one alone", async () => {
  link(["app", "development"]);
  writeFileSync(env(".env.local"), "MINE=1");
  await prepareWorktree(tree, main);
  expect(readFileSync(env(".env.local"), "utf-8")).toBe("MINE=1");

  rmSync(env(".env.local"));
  writeFileSync(env(".gitignore"), "");
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(false);
  expect(listVariables).not.toHaveBeenCalled();
});

it("still writes the other file when one environment fails", async () => {
  link(["a", "development"], ["b", "staging"]);
  listVariables.mockImplementation(async (id: string) => {
    if (id === "a") throw new Error("no access");
    return reply("owner", { B: "2" });
  });
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(false);
  expect(readFileSync(env(".env.staging"), "utf-8")).toContain("B=2");
  expect(said.join()).toContain("could not download .env.local");
});

it("merges projects that share a file: active wins, strictest access applies", async () => {
  link(["active", "development"], ["other", "development"]);
  listVariables.mockImplementation(async (id: string) =>
    id === "active"
      ? reply("owner", { SAME: "active" })
      : reply("viewer", { SAME: "other", EXTRA: "1" })
  );
  await prepareWorktree(tree, main);
  const content = readFileSync(env(".env.local"), "utf-8");
  expect(content).toContain("SAME=active");
  expect(content).toContain("EXTRA=1");
  expect(statSync(env(".env.local")).mode & 0o777).toBe(0o400);
});

it("does nothing but say so when signed out", async () => {
  link(["app", "development"]);
  signedIn.mockReturnValue(false);
  await prepareWorktree(tree, main);
  expect(said.join()).toContain("envpilot login");
  expect(listVariables).not.toHaveBeenCalled();
});

it("refuses a partial set instead of writing it", async () => {
  link(["app", "development"]);
  listVariables.mockResolvedValue({
    ...reply("owner", { A: "1" }),
    decryptionFailures: ["B"],
  });
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(false);
  expect(said.join()).toContain("could not return every variable");
});

it("links apps to a root file that was already there", async () => {
  link(["app", "development"]);
  mkdirSync(join(main, "web"));
  mkdirSync(join(tree, "web"));
  writeFileSync(join(tree, "web", "a.ts"), "");
  execFileSync("git", ["add", "web"], { cwd: tree });
  symlinkSync("../.env.local", join(main, "web", ".env.local"));
  writeFileSync(env(".env.local"), "MINE=1");
  await prepareWorktree(tree, main);
  expect(readFileSync(env("web/.env.local"), "utf-8")).toBe("MINE=1");
});

it("says why an empty project gets no file", async () => {
  link(["app", "development"]);
  listVariables.mockResolvedValue(reply("owner", {}));
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(false);
  expect(said.join()).toContain("no development variables yet");
});

it("names a production project it left out of a mixed repo", async () => {
  link(["app", "development"], ["billing", "production"]);
  listVariables.mockResolvedValue(reply("owner", { A: "1" }));
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(true);
  expect(said.join()).toContain("left out billing");
});

it("refuses a set the server cut short", async () => {
  link(["app", "development"]);
  listVariables.mockResolvedValue({
    ...reply("owner", { A: "1" }),
    truncatedAt: 1000,
  });
  await prepareWorktree(tree, main);
  expect(existsSync(env(".env.local"))).toBe(false);
});

it("starts nothing new once time is up", async () => {
  link(["app", "development"]);
  await prepareWorktree(tree, main, AbortSignal.abort());
  expect(listVariables).not.toHaveBeenCalled();
});

it("says so when not a single variable could be read", async () => {
  link(["app", "development"]);
  listVariables.mockResolvedValue({
    ...reply("owner", {}),
    decryptionFailures: ["A"],
  });
  await prepareWorktree(tree, main);
  expect(said.join()).toContain("could not return every variable");
});

it("fills a folder that has its own link", async () => {
  mkdirSync(join(main, "apps", "web", "src"), { recursive: true });
  writeFileSync(join(main, "apps", "web", "src", "a.ts"), "");
  git("add", ".");
  git("commit", "-qm", "web");
  const nested = `${tree}-2`;
  git("worktree", "add", "-q", nested);
  writeFileSync(
    join(main, "apps", "web", ".envpilot"),
    JSON.stringify({
      version: 1,
      activeProjectId: "web",
      projects: [
        { projectId: "web", organizationId: "org", environment: "development" },
      ],
    })
  );
  listVariables.mockResolvedValue(reply("owner", { WEB: "1" }));
  await prepareWorktree(nested, main);
  expect(
    readFileSync(join(nested, "apps", "web", ".env.local"), "utf-8")
  ).toContain("WEB=1");
  expect(existsSync(join(nested, ".env.local"))).toBe(false);

  // With the root linked as well, a leftover link to its file is not copied:
  // the app would run with the root project's values.
  link(["app", "development"]);
  symlinkSync("../../.env.local", join(main, "apps", "web", ".env.local"));
  listVariables.mockImplementation(async (projectId: string) => {
    if (projectId === "web") throw new Error("offline");
    return reply("owner", { ROOT: "1" });
  });
  rmSync(join(nested, "apps", "web", ".env.local"));
  await prepareWorktree(nested, main);
  expect(existsSync(join(nested, ".env.local"))).toBe(true);
  expect(existsSync(join(nested, "apps", "web", ".env.local"))).toBe(false);
});
