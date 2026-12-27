import { createAPIClient } from "../lib/api.js";
import {
  formatArgv,
  getTopLevelCommandCatalog,
} from "../lib/command-catalog.js";
import { isAuthenticated } from "../lib/config.js";
import {
  diffEnvVars,
  getEnvPathForEnvironment,
  readEnvFile,
} from "../lib/env-file.js";
import { errorMessage } from "../lib/errors.js";
import {
  getActiveProject,
  linkProblem,
  readProjectConfigV2,
} from "../lib/project-config.js";
import type { ProjectEntry } from "../types/index.js";

export type Folder =
  | { kind: "signed-out" }
  | { kind: "unlinked"; problem: string | null }
  | { kind: "linked"; project: ProjectEntry; envPath: string };

export function readFolder(): Folder {
  if (!isAuthenticated()) return { kind: "signed-out" };
  const link = readProjectConfigV2();
  const project = link && getActiveProject(link);
  if (!project) return { kind: "unlinked", problem: linkProblem() };
  return {
    kind: "linked",
    project,
    envPath: getEnvPathForEnvironment(project.environment),
  };
}

export type EnvCheck =
  | { kind: "checking" }
  | { kind: "failed"; reason: string }
  | {
      kind: "done";
      fileExists: boolean;
      canPush: boolean;
      total: number;
      /** Names only. Values never reach the screen. */
      missing: string[];
      different: string[];
      onlyHere: string[];
    };

/** Compares the real values, the way `pull` does, and never throws. */
export async function checkEnvFile(
  project: ProjectEntry,
  envPath: string
): Promise<EnvCheck> {
  try {
    const { variables, meta, decryptionFailures, truncatedAt } =
      await createAPIClient().listVariables(
        project.projectId,
        project.environment
      );
    const scope = meta?.environmentScope;
    if (Array.isArray(scope) && !scope.includes(project.environment)) {
      return {
        kind: "failed",
        reason: `You do not have access to ${project.environment}.`,
      };
    }
    if (decryptionFailures.length > 0 || truncatedAt !== undefined) {
      return {
        kind: "failed",
        reason: "Envpilot could not read every variable.",
      };
    }

    const local = readEnvFile(envPath);
    const remote = Object.fromEntries(variables.map((v) => [v.key, v.value]));
    const { added, removed, changed } = diffEnvVars(local ?? {}, remote);
    return {
      kind: "done",
      fileExists: local !== null,
      canPush: meta?.hasWriteAccess !== false,
      total: variables.length,
      missing: Object.keys(removed).sort(),
      different: Object.keys(changed).sort(),
      onlyHere: Object.keys(added).sort(),
    };
  } catch (error) {
    return { kind: "failed", reason: errorMessage(error) };
  }
}

export interface StatusLine {
  text: string;
  tone: "good" | "attention" | "quiet";
}

function named(keys: string[]): string {
  const shown = keys.slice(0, 4).join(", ");
  return keys.length > 4 ? `${shown} and ${keys.length - 4} more` : shown;
}

export function describeEnvFile(check: EnvCheck): StatusLine[] {
  if (check.kind === "checking") return [{ text: "Checking…", tone: "quiet" }];
  if (check.kind === "failed") {
    return [{ text: `Not checked. ${check.reason}`, tone: "attention" }];
  }

  const { fileExists, total, missing, different, onlyHere } = check;
  if (total === 0 && onlyHere.length === 0) {
    return [{ text: "No variables in Envpilot yet", tone: "quiet" }];
  }
  if (!fileExists) {
    const count = total === 1 ? "1 variable" : `${total} variables`;
    return [
      { text: `Not on this computer yet. ${count} to get.`, tone: "attention" },
    ];
  }

  const lines: StatusLine[] = [];
  if (missing.length > 0) {
    lines.push({ text: `Missing here: ${named(missing)}`, tone: "attention" });
  }
  if (different.length > 0) {
    lines.push({
      text: `Different from Envpilot: ${named(different)}`,
      tone: "attention",
    });
  }
  if (onlyHere.length > 0) {
    // `pull` leaves the file alone when Envpilot has nothing.
    const removes = onlyHere.length === 1 ? "it" : "them";
    const warning = total > 0 ? ` (getting the latest removes ${removes})` : "";
    lines.push({
      text: `Only here: ${named(onlyHere)}${warning}`,
      tone: "attention",
    });
  }
  return lines.length > 0 ? lines : [{ text: "Up to date", tone: "good" }];
}

export interface Choice {
  label: string;
  argv: string[];
  description?: string;
}

export function homeChoices(folder: Folder, check: EnvCheck): Choice[] {
  if (folder.kind === "signed-out") {
    return [{ label: "Sign in", argv: ["login"] }];
  }
  if (folder.kind === "unlinked") {
    return [
      folder.problem
        ? { label: "Set this folder up again", argv: ["init", "--force"] }
        : { label: "Connect this folder to a project", argv: ["init"] },
      { label: "See my projects", argv: ["list", "projects"] },
    ];
  }

  const canPush = check.kind === "done" && check.fileExists && check.canPush;
  return [
    { label: "Get the latest variables", argv: ["pull"] },
    ...(canPush
      ? [{ label: "Send my changes to Envpilot", argv: ["push"] }]
      : []),
    { label: "Add or change one variable", argv: ["secrets", "set"] },
    { label: "See all variables", argv: ["list", "variables"] },
    { label: "Switch environment or project", argv: ["switch"] },
    { label: "Something is not working", argv: ["doctor"] },
  ];
}

/** They need arguments, and `export` would print every secret. */
const SHOWS_HELP = new Set(["run", "export", "projects"]);

/** Commands named like the search come before those that only mention it. */
export function allChoices(query: string): Choice[] {
  const wanted = query.trim().toLowerCase();
  const byName: Choice[] = [];
  const byMention: Choice[] = [];
  for (const command of getTopLevelCommandCatalog()) {
    const { id, title, argv, description, keywords } = command;
    if (id === "open" || id === "ui") continue;
    const name = `${title} ${formatArgv(argv)}`.toLowerCase();
    const mentions = `${description} ${keywords.join(" ")}`.toLowerCase();
    const choice = {
      label: title,
      argv: SHOWS_HELP.has(id) ? [...argv, "--help"] : argv,
      description,
    };
    if (name.includes(wanted)) byName.push(choice);
    else if (mentions.includes(wanted)) byMention.push(choice);
  }
  return [...byName, ...byMention];
}
