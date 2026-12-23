import { existsSync, lstatSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { Command } from "commander";
import { createAPIClient, refreshesSettled } from "../lib/api.js";
import { isAuthenticated } from "../lib/config.js";
import {
  applyFileProtection,
  getEnvPathForEnvironment,
  writeEnvFile,
} from "../lib/env-file.js";
import { sanitizeConvexError } from "../lib/errors.js";
import {
  CONFIG_FILE_NAME,
  readProjectConfigV2,
} from "../lib/project-config.js";
import {
  copyEnvLinks,
  isIgnored,
  mainCheckoutOf,
  trackedDirectories,
} from "../lib/worktree.js";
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

/** Write one env file from its projects, unless one is already there. */
async function writeEnvironment(
  root: string,
  path: string,
  environment: string,
  projects: readonly ProjectEntry[]
): Promise<void> {
  const name = relative(root, path);
  if (!isIgnored(path, root)) {
    say(`${name} is not in .gitignore, so it was not written.`);
    return;
  }
  const isAlreadyHere = () => {
    if (!exists(path)) return false;
    say(`${name} is already here, so it was left alone.`);
    return true;
  };
  if (isAlreadyHere()) return;

  const api = createAPIClient();
  const responses = await Promise.all(
    projects.map((project) =>
      api.listVariables(project.projectId, environment, project.organizationId)
    )
  );
  // A file with some secrets missing looks fine until the app breaks.
  const unreadable = responses.flatMap((r) => r.decryptionFailures).length;
  if (unreadable > 0 || responses.some((r) => r.truncatedAt !== undefined)) {
    throw new Error("the server could not return every variable");
  }
  const values = Object.fromEntries(
    responses.flatMap((response) =>
      response.variables.map(({ key, value }) => [key, value])
    )
  );
  const count = Object.keys(values).length;
  if (count === 0) {
    say(
      `there are no ${environment} variables yet, so ${name} was not written.`
    );
    return;
  }
  if (isAlreadyHere()) return;
  writeEnvFile(path, values, { sort: true });

  // Several projects can share one file: the strictest one decides.
  projects.forEach((project, index) => {
    if (index > 0 && !isWritable(path)) return;
    const { meta, variables } = responses[index];
    applyFileProtection(
      path,
      accessFromMeta(meta, variables),
      project.fileProtection
    );
  });
  say(
    `${name} is ready (${count} ${count === 1 ? "variable" : "variables"} from ${projects.map((p) => p.projectName || p.projectId).join(", ")}).`
  );
}

/**
 * Every folder of the repo with a link, `apps/web` as well as the root: a
 * monorepo can link each app on its own, and git only runs the hook once.
 */
function linkedDirectories(root: string, mainRoot: string): string[] {
  return [...new Set([".", ...trackedDirectories(root)])].filter((directory) =>
    existsSync(join(mainRoot, directory, CONFIG_FILE_NAME))
  );
}

export async function prepareWorktree(
  root: string,
  mainRoot: string,
  signal?: AbortSignal
): Promise<void> {
  const directories = linkedDirectories(root, mainRoot);
  if (directories.length === 0) return;
  if (!isAuthenticated()) {
    say(
      "not signed in, so this worktree has no secrets yet. Run `envpilot login`, then `envpilot pull`."
    );
    return;
  }
  for (const directory of directories) {
    await prepareDirectory(root, directory, signal);
  }
  if (directories.includes(".")) linkRootFiles(root, mainRoot, directories);
}

/** Give apps without a link of their own the root's env files again. */
function linkRootFiles(
  root: string,
  mainRoot: string,
  linked: readonly string[]
): void {
  const config = readProjectConfigV2(root);
  if (!config) return;
  const names = [...filesToPrepare(config).keys()]
    .map((environment) => basename(getEnvPathForEnvironment(environment)))
    .filter((name) => exists(join(root, name)));
  copyEnvLinks(mainRoot, root, names, linked);
}

async function prepareDirectory(
  root: string,
  directory: string,
  signal?: AbortSignal
): Promise<void> {
  const target = join(root, directory);
  const config = readProjectConfigV2(target);
  if (!config) return;
  const files = filesToPrepare(config);
  if (files.size === 0) {
    say(
      `${directory === "." ? "this repo" : directory} is linked to production, which is never downloaded by itself. Run \`envpilot pull\` if you need it.`
    );
    return;
  }

  for (const [environment, projects] of files) {
    if (signal?.aborted) return;
    const path = getEnvPathForEnvironment(environment, target);
    try {
      await writeEnvironment(root, path, environment, projects);
    } catch (err) {
      say(
        `could not download ${relative(root, path)} (${sanitizeConvexError(err)}). Run \`envpilot pull\` in this worktree.`
      );
    }
  }
  const skipped = config.projects.filter(
    (project) => project.environment === "production"
  );
  if (skipped.length > 0) {
    say(
      `left out ${skipped.map((p) => p.projectName || p.projectId).join(", ")}: production is never downloaded by itself.`
    );
  }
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

    const outOfTime = new AbortController();
    const timer = setTimeout(() => {
      outOfTime.abort();
      say("gave up after 10 seconds. Run `envpilot pull` in this worktree.");
      void refreshesSettled().then(() => process.exit(0));
    }, TIMEOUT_MS);
    try {
      await prepareWorktree(root, mainRoot, outOfTime.signal);
    } catch (err) {
      say(
        `could not download secrets (${sanitizeConvexError(err)}). Run \`envpilot pull\` in this worktree.`
      );
    }
    clearTimeout(timer);
  });
