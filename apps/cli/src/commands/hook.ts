import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename } from "node:path";
import { Command } from "commander";
import { createAPIClient } from "../lib/api.js";
import { isAuthenticated } from "../lib/config.js";
import {
  applyFileProtection,
  getEnvPathForEnvironment,
  writeEnvFile,
} from "../lib/env-file.js";
import { sanitizeConvexError } from "../lib/errors.js";
import { readProjectConfigV2 } from "../lib/project-config.js";
import { copyEnvLinks, mainCheckoutOf } from "../lib/worktree.js";
import type { ProjectConfigV2, ProjectEntry } from "../types/index.js";
import { accessFromMeta } from "./pull.js";

/** Creating a worktree must never wait on us for longer than this. */
const TIMEOUT_MS = 10_000;

/**
 * Git passes an all-zero previous commit when it fills a new worktree, and a
 * real one when switching branches. The flag is 1 for both, 0 for files.
 */
export function isNewCheckout(previous: string, flag: string): boolean {
  return flag === "1" && /^0+$/.test(previous);
}

/**
 * What to download into a new worktree: every linked project, grouped by the
 * env file it lands in, the active project last so its values win. Never
 * production: agents work in these folders, so that has to be asked for.
 */
export function filesToPrepare(
  config: ProjectConfigV2
): Map<string, ProjectEntry[]> {
  const files = new Map<string, ProjectEntry[]>();
  const isActive = (entry: ProjectEntry) =>
    entry.projectId === config.activeProjectId;
  const entries = [...config.projects].sort(
    (a, b) => Number(isActive(a)) - Number(isActive(b))
  );
  for (const entry of entries) {
    if (entry.environment === "production") continue;
    const group = files.get(entry.environment) ?? [];
    files.set(entry.environment, [...group, entry]);
  }
  return files;
}

function say(message: string): void {
  console.error(`envpilot: ${message}`);
}

function exists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function isIgnored(path: string, root: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

async function prepareWorktree(root: string, mainRoot: string): Promise<void> {
  const config = readProjectConfigV2(root);
  if (!config) return;
  if (!isAuthenticated()) {
    say(
      "not signed in, so this worktree has no secrets yet. Run `envpilot login`, then `envpilot pull`."
    );
    return;
  }

  const files = filesToPrepare(config);
  if (files.size === 0) {
    say(
      "this repo is linked to production, which is never downloaded by itself. Run `envpilot pull` if you need it."
    );
    return;
  }

  const api = createAPIClient();
  const ready: string[] = [];
  for (const [environment, projects] of files) {
    const path = getEnvPathForEnvironment(environment, root);
    const name = basename(path);
    if (exists(path)) continue;
    if (!isIgnored(path, root)) {
      say(`${name} is not in .gitignore, so it was not written.`);
      continue;
    }
    const responses = await Promise.all(
      projects.map((project) =>
        api.listVariables(
          project.projectId,
          environment,
          project.organizationId
        )
      )
    );
    const variables = responses.flatMap((response) => response.variables);
    if (variables.length === 0) continue;
    const values = Object.fromEntries(
      variables.map(({ key, value }) => [key, value])
    );
    const count = Object.keys(values).length;
    writeEnvFile(path, values, { sort: true });
    // The strictest project decides when several share one file.
    projects.forEach((project, index) => {
      if (index > 0 && !isWritable(path)) return;
      const { meta, variables: own } = responses[index];
      applyFileProtection(
        path,
        accessFromMeta(meta, own),
        project.fileProtection
      );
    });
    ready.push(name);
    say(
      `${name} is ready (${count} ${count === 1 ? "variable" : "variables"} from ${projects.map((p) => p.projectName || p.projectId).join(", ")}).`
    );
  }
  copyEnvLinks(mainRoot, root, ready);
}

function isWritable(path: string): boolean {
  return ((lstatSync(path).mode ?? 0) & 0o200) !== 0;
}

export const hookCommand = new Command("hook").description(
  "Run by the git hooks Envpilot installs"
);

hookCommand
  .command("post-checkout")
  .description("Download secrets into a new git worktree")
  .argument("<previous>", "Previous commit, from git")
  .argument("<current>", "New commit, from git")
  .argument("<flag>", "1 for a branch checkout, from git")
  .action(async (previous: string, _current: string, flag: string) => {
    const root = process.cwd();
    const mainRoot = mainCheckoutOf(root);
    if (!isNewCheckout(previous, flag) || !mainRoot) return;

    const timer = setTimeout(() => {
      say("gave up after 10 seconds. Run `envpilot pull` in this worktree.");
      process.exit(0);
    }, TIMEOUT_MS);
    try {
      await prepareWorktree(root, mainRoot);
    } catch (err) {
      say(
        `could not download secrets (${sanitizeConvexError(err)}). Run \`envpilot pull\` in this worktree.`
      );
    }
    clearTimeout(timer);
  });
