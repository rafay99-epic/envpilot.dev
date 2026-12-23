import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filesToPrepare, isNewCheckout } from "../src/commands/hook.js";
import { setUpWorktrees } from "../src/commands/init.js";
import {
  installCommitGuard,
  installWorktreeHook,
  worktreeHookState,
} from "../src/lib/commit-guard.js";
import {
  addToGitignore,
  deleteProjectConfig,
  ensureEnvInGitignore,
  findProjectConfigDir,
  linkDirIn,
  readProjectConfigV2,
  unlinkedMainCheckout,
  writeProjectConfigV2,
} from "../src/lib/project-config.js";
import { copyEnvLinks, mainCheckoutOf } from "../src/lib/worktree.js";
import type { ProjectConfigV2, ProjectEntry } from "../src/types/index.js";

const ZERO = "0".repeat(40);
let base: string;
let main: string;
let tree: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }
  );

const entry = (
  projectId: string,
  environment: ProjectEntry["environment"]
): ProjectEntry => ({
  projectId,
  organizationId: "org",
  projectName: projectId,
  organizationName: "Org",
  environment,
});
const config = (
  active: string,
  ...projects: ProjectEntry[]
): ProjectConfigV2 => ({
  version: 1,
  activeProjectId: active,
  projects,
});

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "envpilot-wt-")));
  main = join(base, "main");
  tree = join(base, "tree");
  mkdirSync(join(main, "apps", "web"), { recursive: true });
  git(main, "init", "-q");
  writeFileSync(join(main, ".gitignore"), ".envpilot\n.env.local\n");
  writeFileSync(join(main, "apps", "web", "a.ts"), "");
  git(main, "add", ".");
  git(main, "commit", "-qm", "a");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("a worktree uses the main checkout's link", () => {
  beforeEach(() => {
    writeProjectConfigV2(config("p1", entry("p1", "development")), main);
    git(main, "worktree", "add", "-q", tree);
  });

  it("finds it from the worktree root and from a folder inside", () => {
    expect(mainCheckoutOf(tree)).toBe(main);
    expect(mainCheckoutOf(main)).toBeNull();
    expect(findProjectConfigDir(tree)).toBe(main);
    expect(findProjectConfigDir(join(tree, "apps", "web"))).toBe(main);
  });

  it("prefers a link for the same folder", () => {
    writeFileSync(
      join(main, "apps", "web", ".envpilot"),
      JSON.stringify(config("web", entry("web", "development")))
    );
    expect(findProjectConfigDir(join(tree, "apps", "web"))).toBe(
      join(main, "apps", "web")
    );
  });

  it("never changes or deletes the main checkout's link", () => {
    expect(deleteProjectConfig(tree)).toBe(false);
    writeProjectConfigV2(
      config("p2", entry("p2", "staging")),
      join(tree, "apps")
    );
    expect(existsSync(join(tree, ".envpilot"))).toBe(true);
    expect(readProjectConfigV2(tree)?.activeProjectId).toBe("p2");
    expect(readProjectConfigV2(main)?.activeProjectId).toBe("p1");
  });
});

it("changing one app's borrowed link leaves the other apps alone", () => {
  const link = (app: string) => {
    mkdirSync(join(main, "apps", app), { recursive: true });
    writeFileSync(join(main, "apps", app, "b.ts"), "");
    writeFileSync(
      join(main, "apps", app, ".envpilot"),
      JSON.stringify(config(app, entry(app, "development")))
    );
  };
  link("web");
  link("api");
  git(main, "add", ".");
  git(main, "commit", "-qm", "apps");
  git(main, "worktree", "add", "-q", tree);
  const at = (app: string) => join(tree, "apps", app);
  writeProjectConfigV2(config("web", entry("web", "staging")), at("web"));
  expect(linkDirIn(at("api"))).toBe(at("api"));
  expect(existsSync(join(tree, ".envpilot"))).toBe(false);
  expect(readProjectConfigV2(at("web"))?.projects[0].environment).toBe(
    "staging"
  );
  expect(readProjectConfigV2(at("api"))?.activeProjectId).toBe("api");
});

it("ignores a link where it was saved, not where the command ran", () => {
  writeFileSync(join(main, ".gitignore"), ".env.local\n");
  git(main, "commit", "-qam", "link not ignored");
  writeProjectConfigV2(config("p1", entry("p1", "development")), main);
  git(main, "worktree", "add", "-q", tree);
  const web = join(tree, "apps", "web");
  vi.spyOn(process, "cwd").mockReturnValue(web);
  writeProjectConfigV2(config("p2", entry("p2", "staging")));
  addToGitignore();
  vi.restoreAllMocks();
  expect(git(tree, "check-ignore", ".envpilot").trim()).toBe(".envpilot");
  expect(existsSync(join(web, ".gitignore"))).toBe(false);
});

describe("keeping env files out of git", () => {
  const ignore = (content: string) => {
    writeFileSync(join(main, ".gitignore"), content);
    ensureEnvInGitignore(main);
    ensureEnvInGitignore(main);
    return readFileSync(join(main, ".gitignore"), "utf-8");
  };

  it("adds every env file the CLI writes, once", () => {
    expect(ignore("node_modules\n.env")).toBe(
      "node_modules\n.env\n.env.local\n.env.staging\n.env.production\n"
    );
  });

  it("adds nothing when a pattern covers them", () => {
    expect(ignore(".env*\n")).toBe(".env*\n");
  });
});

it("knows when only the worktree is linked, not the main checkout", () => {
  git(main, "worktree", "add", "-q", tree);
  writeProjectConfigV2(config("p1", entry("p1", "development")), tree);
  expect(unlinkedMainCheckout(tree)).toBe(main);
  writeProjectConfigV2(config("p1", entry("p1", "development")), main);
  expect(unlinkedMainCheckout(tree)).toBeNull();
  expect(unlinkedMainCheckout(main)).toBeNull();
});

it("a worktree of a bare repository has no main checkout", () => {
  git(base, "clone", "-q", "--bare", main, "bare.git");
  git(join(base, "bare.git"), "worktree", "add", "-q", tree);
  expect(mainCheckoutOf(tree)).toBeNull();
  expect(findProjectConfigDir(tree)).toBeNull();
});

describe("what a new worktree gets", () => {
  it("only acts on a new checkout, not a branch switch or a file", () => {
    expect(isNewCheckout(ZERO, "1")).toBe(true);
    expect(isNewCheckout("9ce629bd", "1")).toBe(false);
    expect(isNewCheckout(ZERO, "0")).toBe(false);
  });

  it("skips production and puts the active project last, so it wins", () => {
    const files = filesToPrepare(
      config(
        "a",
        entry("a", "development"),
        entry("b", "development"),
        entry("c", "staging"),
        entry("d", "production")
      )
    );
    expect([...files.keys()]).toEqual(["development", "staging"]);
    expect(files.get("development")?.map((p) => p.projectId)).toEqual([
      "b",
      "a",
    ]);
  });

  it("recreates env links to the root file, and no other link", () => {
    writeFileSync(join(main, ".env.local"), "A=1");
    writeFileSync(join(base, "outside"), "B=1");
    symlinkSync("../../.env.local", join(main, "apps", "web", ".env.local"));
    symlinkSync(
      join(base, "outside"),
      join(main, "apps", "web", ".env.staging")
    );
    git(main, "worktree", "add", "-q", tree);
    writeFileSync(join(tree, ".env.local"), "A=2");
    expect(copyEnvLinks(main, tree, [".env.local", ".env.staging"])).toEqual([
      "apps/web/.env.local",
    ]);
    expect(readFileSync(join(tree, "apps", "web", ".env.local"), "utf-8")).toBe(
      "A=2"
    );
    expect(
      lstatSync(join(tree, "apps", "web", ".env.local")).isSymbolicLink()
    ).toBe(true);
  });
});

it("does not create an env link git would pick up", () => {
  writeFileSync(join(main, ".gitignore"), "/.env.local\n");
  git(main, "commit", "-qam", "only the root one");
  writeFileSync(join(main, ".env.local"), "A=1");
  symlinkSync("../../.env.local", join(main, "apps", "web", ".env.local"));
  git(main, "worktree", "add", "-q", tree);
  expect(copyEnvLinks(main, tree, [".env.local"])).toEqual([]);
});

describe("installing the hook", () => {
  const hook = () => join(main, ".git", "hooks", "post-checkout");

  it("installs once, however often it runs", () => {
    expect(worktreeHookState(main).state).toBe("missing");
    installWorktreeHook(main);
    installWorktreeHook(main);
    expect(worktreeHookState(main).state).toBe("installed");
    expect(readFileSync(hook(), "utf-8").match(/WORKTREE_START/g)).toHaveLength(
      1
    );
  });

  it("prints nothing when a script asked for JSON", () => {
    vi.spyOn(process, "cwd").mockReturnValue(main);
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    setUpWorktrees({ quiet: true });
    expect(print).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(worktreeHookState(main).state).toBe("installed");
  });

  it("keeps a hook that is already there, and runs before it can exit", () => {
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(hook(), "#!/bin/bash\necho mine\nexit 0\n");
    installWorktreeHook(main);
    const content = readFileSync(hook(), "utf-8");
    expect(content).toMatch(/^#!\/bin\/bash\n/);
    expect(content).toMatch(/WORKTREE_END\n\necho mine\nexit 0\n$/);
  });

  it("leaves a committed hooks folder and a non-shell hook alone", () => {
    git(main, "config", "core.hooksPath", ".husky");
    expect(installWorktreeHook(main).state).toBe("manual");
    expect(existsSync(join(main, ".husky"))).toBe(false);
    git(main, "config", "--unset", "core.hooksPath");
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(hook(), "#!/usr/bin/env python3\nprint(1)\n");
    expect(installWorktreeHook(main).state).toBe("manual");
  });

  it("does not add a second call next to a line added by hand", () => {
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    const line = '#!/bin/sh\nenvpilot hook post-checkout "$@" || true\n';
    writeFileSync(hook(), line);
    expect(installWorktreeHook(main).state).toBe("installed");
    expect(readFileSync(hook(), "utf-8")).toBe(line);
  });

  it("counts as missing once an upgrade moved node, and is repaired", () => {
    installWorktreeHook(main);
    const good = readFileSync(hook(), "utf-8");
    writeFileSync(hook(), good.replaceAll(process.execPath, "/gone/node"));
    expect(worktreeHookState(main).state).toBe("missing");
    installWorktreeHook(main);
    expect(readFileSync(hook(), "utf-8")).toBe(good);
  });

  it("does not take a commented-out line for an installed hook", () => {
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(hook(), "#!/bin/sh\n# envpilot hook post-checkout\n");
    installWorktreeHook(main);
    expect(readFileSync(hook(), "utf-8")).toContain("WORKTREE_START");
  });

  it.each([
    ["#!/bin/sh", "installed"],
    ["#!/usr/bin/env bash", "installed"],
    ["#!/bin/zsh -e", "installed"],
    ["#!/usr/bin/env fish", "manual"],
    ["#!/bin/tcsh", "manual"],
    ["#!/home/sh/bin/python3", "manual"],
  ])("%s hook: %s", (shebang, state) => {
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(hook(), `${shebang}\necho mine\n`);
    expect(installWorktreeHook(main).state).toBe(state);
  });

  it("does not put the commit guard in a hook that is not shell", () => {
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    const preCommit = join(main, ".git", "hooks", "pre-commit");
    writeFileSync(preCommit, "#!/usr/bin/env python3\nprint(1)\n");
    expect(installCommitGuard(main).installed).toBe(false);
    expect(readFileSync(preCommit, "utf-8")).not.toContain("ENVPILOT");
  });

  it("never edits a committed hook that already has the line", () => {
    mkdirSync(join(main, ".husky"));
    const shared = join(main, ".husky", "post-checkout");
    const line = '#!/bin/sh\nenvpilot hook post-checkout "$@" || true\n';
    writeFileSync(shared, line);
    git(main, "config", "core.hooksPath", ".husky");
    expect(installWorktreeHook(main).state).toBe("installed");
    expect(readFileSync(shared, "utf-8")).toBe(line);
  });

  it("does not follow a link to a hooks folder other repos use", () => {
    const outside = join(base, "shared-hooks");
    mkdirSync(outside);
    rmSync(join(main, ".git", "hooks"), { recursive: true, force: true });
    symlinkSync(outside, join(main, ".git", "hooks"));
    expect(installWorktreeHook(main).state).toBe("manual");
    expect(existsSync(join(outside, "post-checkout"))).toBe(false);
  });

  it("uses a submodule's own hooks, not its parent's", () => {
    git(base, "clone", "-q", main, "library");
    git(
      main,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "--quiet",
      "add",
      join(base, "library"),
      "library"
    );
    installWorktreeHook(join(main, "library"));
    expect(existsSync(hook())).toBe(false);
    expect(
      existsSync(join(main, ".git/modules/library/hooks/post-checkout"))
    ).toBe(true);
  });

  it("runs for a new worktree only, and never fails the checkout", () => {
    // Stands in for the CLI: records its arguments, then fails.
    const cli = join(base, "it's cli.js");
    writeFileSync(
      cli,
      `require("fs").appendFileSync(${JSON.stringify(join(base, "calls"))}, process.argv.slice(2, 4).join(" ") + " in " + process.cwd() + "\\n"); process.exit(1);`
    );
    chmodSync(cli, 0o755);
    const original = process.argv[1];
    process.argv[1] = cli;
    try {
      installWorktreeHook(main);
    } finally {
      process.argv[1] = original;
    }
    git(main, "worktree", "add", "-q", tree);
    git(main, "checkout", "-q", "-b", "other");
    expect(readFileSync(join(base, "calls"), "utf-8")).toBe(
      `hook post-checkout in ${tree}\n`
    );
    expect(existsSync(join(tree, "apps", "web", "a.ts"))).toBe(true);
  });
});
