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

export const CONFIG_FILE_NAME = ".envpilot";

function atomicWriteFileSync(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf-8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function findProjectConfigDir(
  directory: string = process.cwd()
): string | null {
  return findLocalConfigDir(directory) ?? findMainCheckoutConfigDir(directory);
}

export function findMainCheckoutConfigDir(
  directory: string = process.cwd()
): string | null {
  const worktreeRoot = findRepoRoot(directory);
  const mainRoot = worktreeRoot && mainCheckoutOf(worktreeRoot);
  if (!worktreeRoot || !mainRoot) return null;
  return walkUpToRepoRoot(
    join(mainRoot, relative(worktreeRoot, resolve(directory)))
  );
}

export function unlinkedMainCheckout(
  directory: string = process.cwd()
): string | null {
  const worktreeRoot = findRepoRoot(directory);
  const mainRoot = worktreeRoot && mainCheckoutOf(worktreeRoot);
  return mainRoot && !findMainCheckoutConfigDir(directory) ? mainRoot : null;
}

export function findLocalConfigDir(
  directory: string = process.cwd()
): string | null {
  return walkUpToRepoRoot(directory);
}

function isConfigFile(path: string): boolean {
  // The VS Code extension keeps a DIRECTORY called ~/.envpilot.
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function walkUpToRepoRoot(directory: string): string | null {
  const { root } = parsePath(directory);
  const home = homedir();
  let current = directory;
  for (;;) {
    if (isConfigFile(join(current, CONFIG_FILE_NAME))) return current;
    if (existsSync(join(current, ".git"))) return null;
    if (current === root || current === home) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function getProjectConfigPath(
  directory: string = process.cwd()
): string {
  return join(findProjectConfigDir(directory) ?? directory, CONFIG_FILE_NAME);
}

export function linkDirIn(directory: string): string {
  const local = findLocalConfigDir(directory);
  if (local) return local;
  const borrowed = findMainCheckoutConfigDir(directory);
  const root = findRepoRoot(directory);
  const mainRoot = root && mainCheckoutOf(root);
  if (!borrowed || !root || !mainRoot) return directory;
  return join(root, relative(mainRoot, borrowed));
}

export function hasProjectConfig(directory: string = process.cwd()): boolean {
  return findProjectConfigDir(directory) !== null;
}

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

export function readProjectConfigV2(
  directory: string = process.cwd()
): ProjectConfigV2 | null {
  const raw = readRawConfig(directory);
  if (!raw || typeof raw !== "object") return null;

  const rawVersion = (raw as Record<string, unknown>).version;
  if (rawVersion === 1 || rawVersion === 2) {
    try {
      const normalized = { ...(raw as Record<string, unknown>), version: 1 };
      const parsed = projectConfigV2Schema.parse(normalized);
      if (rawVersion === 2) {
        writeProjectConfigV2(parsed, directory);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  try {
    const v1 = projectConfigSchema.parse(raw);
    const v2 = migrateV1toV2(v1);
    writeProjectConfigV2(v2, directory);
    return v2;
  } catch {
    return null;
  }
}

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

export function writeProjectConfigV2(
  config: ProjectConfigV2,
  directory: string = process.cwd()
): void {
  const configPath = join(linkDirIn(directory), CONFIG_FILE_NAME);
  atomicWriteFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
}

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

export function writeProjectConfig(
  config: ProjectConfig & { projectName: string },
  directory: string = process.cwd()
): void {
  const existing = readProjectConfigV2(directory);
  if (existing) {
    const updated = updateProjectInConfig(existing, existing.activeProjectId, {
      projectId: config.projectId,
      projectName: config.projectName,
      ...(existing.projects.every(
        (p) => p.organizationId !== config.organizationId
      ) && { organizationName: "" }),
      organizationId: config.organizationId,
      environment: config.environment,
    });
    writeProjectConfigV2(
      { ...updated, activeProjectId: config.projectId },
      directory
    );
  } else {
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

export function deleteProjectConfig(
  directory: string = process.cwd()
): boolean {
  const configDir = findLocalConfigDir(directory);
  if (!configDir) return false;
  const configPath = join(configDir, CONFIG_FILE_NAME);
  unlinkSync(configPath);
  return true;
}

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

const ENV_FILES = [".env", ".env.local", ".env.staging", ".env.production"];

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

export function isEnvTemplate(path: string): boolean {
  const lower = path.toLowerCase();
  return TEMPLATE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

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
