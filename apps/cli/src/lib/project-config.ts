import {
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { execSync } from "node:child_process";
import { homedir } from "node:os";
import {
  join,
  dirname,
  parse as parsePath,
  relative,
  resolve,
} from "node:path";
import {
  projectConfigSchema,
  projectConfigV2Schema,
  type ProjectConfig,
  type ProjectConfigV2,
  type ProjectEntry,
} from "../types/index.js";
import { findRepoRoot, isIgnored, mainCheckoutOf } from "./worktree.js";

// Project config file name
export const CONFIG_FILE_NAME = ".envpilot";

/**
 * Atomically write a text file: write a sibling temp file, then rename it into
 * place. renameSync is atomic within a filesystem, so a crash mid-write can
 * never leave a half-written .envpilot / .gitignore / hook file on disk.
 */
function atomicWriteFileSync(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf-8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

/**
 * Find the nearest .envpilot at or above `directory`.
 *
 * git, npm and dotenv all walk up; only this did not, so `cd apps/web &&
 * envpilot run` failed with "not initialized" in the exact monorepo layout
 * this tool exists to serve.
 *
 * The walk is BOUNDED at the repository root and at the home directory. An
 * unbounded walk reaches ~/.envpilot, and a single stray file there would
 * silently bind every project on the machine to one link. Stopping at the
 * repo root also keeps the answer stable regardless of where the repo is
 * checked out.
 *
 * Returns the DIRECTORY holding the config, or null when there is none.
 */
export function findProjectConfigDir(
  directory: string = process.cwd()
): string | null {
  return findLocalConfigDir(directory) ?? findMainCheckoutConfigDir(directory);
}

/**
 * The link of the main checkout, for a git worktree that has none of its own.
 * `.envpilot` is gitignored, so git never puts it in a new worktree. Reads
 * only: commands that change a link write a copy in the worktree instead (see
 * `linkDirIn`), so one worktree never re-links the others.
 */
export function findMainCheckoutConfigDir(
  directory: string = process.cwd()
): string | null {
  const worktreeRoot = findRepoRoot(directory);
  const mainRoot = worktreeRoot && mainCheckoutOf(worktreeRoot);
  if (!worktreeRoot || !mainRoot) return null;
  // The same place in the main checkout, so apps/web finds apps/web's link.
  return walkUpToRepoRoot(
    join(mainRoot, relative(worktreeRoot, resolve(directory)))
  );
}

/**
 * The main checkout, when `directory` is in a worktree and only the worktree
 * is linked. New worktrees follow the main checkout, so they get nothing yet.
 */
export function unlinkedMainCheckout(
  directory: string = process.cwd()
): string | null {
  const worktreeRoot = findRepoRoot(directory);
  const mainRoot = worktreeRoot && mainCheckoutOf(worktreeRoot);
  return mainRoot && !findMainCheckoutConfigDir(directory) ? mainRoot : null;
}

/** The nearest `.envpilot` inside this checkout. */
export function findLocalConfigDir(
  directory: string = process.cwd()
): string | null {
  return walkUpToRepoRoot(directory);
}

function isConfigFile(path: string): boolean {
  // Must be a FILE. The VS Code extension keeps its session state in a
  // DIRECTORY called ~/.envpilot, and an existsSync check happily matches it,
  // which would make the walk stop somewhere that holds no project link.
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function walkUpToRepoRoot(directory: string): string | null {
  const { root } = parsePath(directory);
  const home = homedir();
  let current = directory;
  for (;;) {
    if (isConfigFile(join(current, CONFIG_FILE_NAME))) return current;
    // The repo root is the last directory worth checking: a config above it
    // belongs to some other project, or to nobody.
    if (existsSync(join(current, ".git"))) return null;
    if (current === root || current === home) return null;
    const parent = dirname(current);
    // dirname() is a fixed point at the root on every platform; guard against
    // it so a malformed path cannot spin here forever.
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Get the path to the project config file, searching upwards from
 * `directory`. Falls back to `directory` itself when no config exists, so
 * callers that WRITE a new config still get a sensible path.
 */
export function getProjectConfigPath(
  directory: string = process.cwd()
): string {
  return join(findProjectConfigDir(directory) ?? directory, CONFIG_FILE_NAME);
}

/**
 * The folder a change to the link is saved in: always inside this checkout. A copy of
 * the main checkout's link goes to the same folder it has there, so changing
 * apps/web's link never changes what apps/api uses.
 */
export function linkDirIn(directory: string): string {
  const local = findLocalConfigDir(directory);
  if (local) return local;
  const borrowed = findMainCheckoutConfigDir(directory);
  const root = findRepoRoot(directory);
  const mainRoot = root && mainCheckoutOf(root);
  if (!borrowed || !root || !mainRoot) return directory;
  return join(root, relative(mainRoot, borrowed));
}

/**
 * Check if a project config file applies to `directory`.
 */
export function hasProjectConfig(directory: string = process.cwd()): boolean {
  return findProjectConfigDir(directory) !== null;
}

// ── V2 Read / Write ──────────────────────────────────────────────────

function readRawConfig(directory: string = process.cwd()): unknown | null {
  const configPath = getProjectConfigPath(directory);
  if (!existsSync(configPath)) return null;
  try {
    return JSON.parse(readFileSync(configPath, "utf-8"));
  } catch {
    return null;
  }
}

function migrateV1toV2(v1: ProjectConfig): ProjectConfigV2 {
  return {
    version: 1 as const,
    activeProjectId: v1.projectId,
    projects: [
      {
        projectId: v1.projectId,
        organizationId: v1.organizationId,
        projectName: "",
        organizationName: "",
        environment: v1.environment,
      },
    ],
  };
}

/**
 * Read multi-project config. Auto-migrates V1 → V2 on disk.
 */
export function readProjectConfigV2(
  directory: string = process.cwd()
): ProjectConfigV2 | null {
  const raw = readRawConfig(directory);
  if (!raw || typeof raw !== "object") return null;

  // Already V2
  const rawVersion = (raw as Record<string, unknown>).version;
  if (rawVersion === 1 || rawVersion === 2) {
    try {
      // Normalize old version: 2 files to version: 1
      const normalized = { ...(raw as Record<string, unknown>), version: 1 };
      const parsed = projectConfigV2Schema.parse(normalized);
      // Rewrite to disk if version was old format
      if (rawVersion === 2) {
        writeProjectConfigV2(parsed, directory);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  // V1 → migrate
  try {
    const v1 = projectConfigSchema.parse(raw);
    const v2 = migrateV1toV2(v1);
    writeProjectConfigV2(v2, directory);
    return v2;
  } catch {
    return null;
  }
}

/** Why the link that applies here cannot be read, or null when it can. */
export function linkProblem(directory: string = process.cwd()): string | null {
  const configDir = findProjectConfigDir(directory);
  if (!configDir || readProjectConfigV2(directory)) return null;
  const path = join(configDir, CONFIG_FILE_NAME);
  const raw = readRawConfig(directory);
  if (!raw || typeof raw !== "object") return `${path} is not valid JSON.`;
  const result =
    "version" in raw
      ? projectConfigV2Schema.safeParse(
          raw.version === 2 ? { ...raw, version: 1 } : raw
        )
      : projectConfigSchema.safeParse(raw);
  const issue = result.error?.issues[0];
  return issue
    ? `${path} has a problem at "${issue.path.join(".")}": ${issue.message}.`
    : `${path} cannot be read.`;
}

/**
 * Write multi-project config to disk
 */
export function writeProjectConfigV2(
  config: ProjectConfigV2,
  directory: string = process.cwd()
): void {
  const configPath = join(linkDirIn(directory), CONFIG_FILE_NAME);
  atomicWriteFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
}

// ── V2 Helpers ───────────────────────────────────────────────────────

export function getActiveProject(config: ProjectConfigV2): ProjectEntry | null {
  return (
    config.projects.find((p) => p.projectId === config.activeProjectId) ||
    config.projects[0] ||
    null
  );
}

export function resolveProject(
  config: ProjectConfigV2,
  identifier?: string
): ProjectEntry | null {
  if (!identifier) return getActiveProject(config);
  return (
    config.projects.find(
      (p) =>
        p.projectId === identifier ||
        p.projectName.toLowerCase() === identifier.toLowerCase()
    ) || null
  );
}

export function addProjectToConfig(
  config: ProjectConfigV2,
  entry: ProjectEntry
): ProjectConfigV2 {
  if (config.projects.some((p) => p.projectId === entry.projectId)) {
    throw new Error("Project already linked");
  }
  return { ...config, projects: [...config.projects, entry] };
}

export function removeProjectFromConfig(
  config: ProjectConfigV2,
  projectId: string
): ProjectConfigV2 | null {
  const filtered = config.projects.filter((p) => p.projectId !== projectId);
  if (filtered.length === 0) return null;
  const activeId =
    config.activeProjectId === projectId
      ? filtered[0].projectId
      : config.activeProjectId;
  return { ...config, activeProjectId: activeId, projects: filtered };
}

export function setActiveProjectInConfig(
  config: ProjectConfigV2,
  projectId: string
): ProjectConfigV2 {
  if (!config.projects.some((p) => p.projectId === projectId)) {
    throw new Error("Project not found in config");
  }
  return { ...config, activeProjectId: projectId };
}

export function updateProjectInConfig(
  config: ProjectConfigV2,
  projectId: string,
  updates: Partial<ProjectEntry>
): ProjectConfigV2 {
  return {
    ...config,
    projects: config.projects.map((p) =>
      p.projectId === projectId ? { ...p, ...updates } : p
    ),
  };
}

// ── V1 Compat (delegates to V2 internally) ───────────────────────────

/**
 * Read the project config file (returns active project as V1 shape)
 */
export function readProjectConfig(
  directory: string = process.cwd()
): ProjectConfig | null {
  const v2 = readProjectConfigV2(directory);
  if (!v2) return null;
  const active = getActiveProject(v2);
  if (!active) return null;
  return {
    projectId: active.projectId,
    organizationId: active.organizationId,
    environment: active.environment,
  };
}

/**
 * Write the project config file (V1 compat — wraps as V2)
 */
export function writeProjectConfig(
  config: ProjectConfig & { projectName: string },
  directory: string = process.cwd()
): void {
  const existing = readProjectConfigV2(directory);
  if (existing) {
    // Update/replace the active project entry
    const updated = updateProjectInConfig(existing, existing.activeProjectId, {
      projectId: config.projectId,
      projectName: config.projectName,
      ...(existing.projects.every(
        (p) => p.organizationId !== config.organizationId
      ) && { organizationName: "" }),
      organizationId: config.organizationId,
      environment: config.environment,
    });
    // Also update activeProjectId in case it changed
    writeProjectConfigV2(
      { ...updated, activeProjectId: config.projectId },
      directory
    );
  } else {
    // Fresh write
    writeProjectConfigV2(
      {
        version: 1 as const,
        activeProjectId: config.projectId,
        projects: [
          {
            projectId: config.projectId,
            organizationId: config.organizationId,
            projectName: config.projectName,
            organizationName: "",
            environment: config.environment,
          },
        ],
      },
      directory
    );
  }
}

/**
 * Update the project config file (updates active project's fields)
 */
export function updateProjectConfig(
  updates: Partial<ProjectConfig>,
  directory: string = process.cwd()
): void {
  const v2 = readProjectConfigV2(directory);
  if (!v2) {
    throw new Error("No project config found. Run `envpilot init` first.");
  }
  const active = getActiveProject(v2);
  if (!active) {
    throw new Error("No active project found.");
  }
  const updated = updateProjectInConfig(v2, active.projectId, updates);
  writeProjectConfigV2(updated, directory);
}

/**
 * Delete this checkout's project config file, never the main checkout's.
 */
export function deleteProjectConfig(
  directory: string = process.cwd()
): boolean {
  const configDir = findLocalConfigDir(directory);
  if (!configDir) return false;
  const configPath = join(configDir, CONFIG_FILE_NAME);
  unlinkSync(configPath);
  return true;
}

// ── Git Helpers (unchanged) ──────────────────────────────────────────

/**
 * Keep `.envpilot` out of git, in the folder that holds it: a link made from a
 * subfolder of a worktree is saved at the worktree's root.
 */
export function addToGitignore(
  directory: string = findLocalConfigDir() ?? process.cwd()
): void {
  const gitignorePath = join(directory, ".gitignore");

  if (!existsSync(gitignorePath)) {
    atomicWriteFileSync(gitignorePath, ".envpilot\n");
    return;
  }

  const content = readFileSync(gitignorePath, "utf-8");
  const lines = content.split("\n");

  if (lines.some((line) => line.trim() === ".envpilot")) {
    return;
  }

  const newContent = content.endsWith("\n")
    ? content + ".envpilot\n"
    : content + "\n.envpilot\n";

  atomicWriteFileSync(gitignorePath, newContent);
}

/** Every env file the CLI can write. */
const ENV_FILES = [".env", ".env.local", ".env.staging", ".env.production"];

/** Which of them git would pick up here. A pattern such as `.env*` counts. */
export function unignoredEnvFiles(directory: string): string[] {
  const gitignorePath = join(directory, ".gitignore");
  const lines = existsSync(gitignorePath)
    ? readFileSync(gitignorePath, "utf-8")
        .split("\n")
        .map((line) => line.trim())
    : [];
  return ENV_FILES.filter(
    (name) =>
      !lines.includes(name) && !isIgnored(join(directory, name), directory)
  );
}

/** Add the env files git does not ignore yet to .gitignore. */
export function ensureEnvInGitignore(directory: string = process.cwd()): void {
  const missing = unignoredEnvFiles(directory);
  if (missing.length === 0) return;
  const gitignorePath = join(directory, ".gitignore");
  const content = existsSync(gitignorePath)
    ? readFileSync(gitignorePath, "utf-8")
    : "";
  const separator = content === "" || content.endsWith("\n") ? "" : "\n";
  atomicWriteFileSync(
    gitignorePath,
    `${content}${separator}${missing.join("\n")}\n`
  );
}

const TEMPLATE_SUFFIXES = [".example", ".sample", ".template", ".dist"];

/**
 * Whether a path is a committed template rather than a real env file.
 * Case-insensitive, so .env.Example counts too.
 */
export function isEnvTemplate(path: string): boolean {
  const lower = path.toLowerCase();
  return TEMPLATE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Real .env files tracked by git. Templates such as .env.example are meant
 * to be committed, so they are left out; counting them made pull and push
 * refuse to run in any repo that ships one.
 */
export function getTrackedEnvFiles(
  directory: string = process.cwd()
): string[] {
  try {
    const result = execSync("git ls-files --cached .env .env.* .env.local", {
      cwd: directory,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    return result
      .trim()
      .split("\n")
      .filter((f) => f.length > 0 && !isEnvTemplate(f));
  } catch {
    return [];
  }
}

/**
 * Check if inside a git repository.
 */
export function isGitRepo(directory: string = process.cwd()): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", {
      cwd: directory,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  }
}
