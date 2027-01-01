import { Command } from "commander";
import chalk from "chalk";
import { ask } from "../lib/prompt.js";
import { pickEnvironment } from "../lib/validators.js";
import {
  success,
  error,
  info,
  warning,
  withSpinner,
  diff as showDiff,
} from "../lib/ui.js";
import { createAPIClient } from "../lib/api.js";
import {
  applyMode,
  ignoreSecretFilePaths,
  modeMatches,
  statusOf,
  type FileStatus,
  writeSecretFile,
} from "../lib/secret-files.js";
import {
  readProjectConfig,
  readProjectConfigV2,
  resolveProject,
  getActiveProject,
  getTrackedEnvFiles,
} from "../lib/project-config.js";
import {
  readEnvFile,
  writeEnvFile,
  getEnvPathForEnvironment,
  diffEnvVars,
  applyFileProtection,
} from "../lib/env-file.js";
import {
  serialize,
  getDefaultFilename,
  ALL_FORMATS,
  type FormatType,
} from "../lib/format-converter.js";
import {
  CLIError,
  ErrorCodes,
  notInitialized,
  unknownProject,
  handleError,
} from "../lib/errors.js";
import { requireSession } from "../lib/session.js";
import { requireLink } from "./init.js";
import {
  normalizeOrgRole,
  formatRoleLabel,
  isFileWritable,
  type ProjectAccess,
} from "../lib/roles.js";
import type { Variable, ProjectEntry, VariablesMeta } from "../types/index.js";

type FileProtection = "auto" | "always" | "never";

type CliVariablesMeta = VariablesMeta & {
  role?: string | null;
  projectRole?: string | null;
};

export function accessFromMeta(
  meta: CliVariablesMeta | undefined,
  variables: Variable[]
): ProjectAccess {
  const role = normalizeOrgRole(meta?.unifiedRole ?? meta?.role);
  return {
    role,
    assigned:
      role === "owner" ||
      (meta?.assigned ??
        (meta?.projectRole !== null && meta?.projectRole !== undefined)),
    environmentScope: meta?.environmentScope ?? null,
    hasWriteAccess:
      meta?.hasWriteAccess ?? variables.some((v) => v.access === "write"),
  };
}

export const pullCommand = new Command("pull")
  .description("Download environment variables to local .env file")
  .option(
    "-e, --env <environment>",
    "Environment (development, staging, production)"
  )
  .option("-f, --file <path>", "Output file path (default: .env)")
  .option("--force", "Overwrite without confirmation")
  .option(
    "--format <format>",
    "Output format: env, json, yaml, docker-compose, aws, vercel, netlify",
    "env"
  )
  .option(
    "--prefix <prefix>",
    "AWS Parameter Store path prefix (default: /project-name)"
  )
  .option("--dry-run", "Show what would be downloaded without writing")
  .option(
    "--files",
    "Also materialise secret files (keystores, SSH keys, certificates)"
  )
  .option("--project <name-or-id>", "Pull a specific linked project")
  .option("--all", "Pull all linked projects")
  .action(async (options) => {
    try {
      await requireSession();

      if (options.all) {
        if (options.env || options.file) {
          error("Cannot use --env or --file with --all.");
          process.exit(1);
        }
        await pullAllProjects(options);
        return;
      }

      if (options.project) {
        const configV2 = readProjectConfigV2();
        if (!configV2) throw notInitialized();

        const project = resolveProject(configV2, options.project);
        if (!project) {
          throw unknownProject(configV2, options.project);
        }

        await pullSingleProject(project, options);
        return;
      }

      await requireLink();
      const projectConfig = readProjectConfig();
      if (!projectConfig) throw notInitialized();

      checkTrackedFiles();

      const configV2ForActive = readProjectConfigV2();
      const activeEntry = configV2ForActive
        ? getActiveProject(configV2ForActive)
        : null;

      const environment = pickEnvironment(
        options.env,
        projectConfig.environment
      );
      const fmt = (options.format || "env") as FormatType;
      if (!ALL_FORMATS.includes(fmt)) {
        error(`Unknown format: ${fmt}. Supported: ${ALL_FORMATS.join(", ")}`);
        process.exit(1);
      }
      const outputPath =
        options.file ||
        (fmt === "env"
          ? getEnvPathForEnvironment(environment)
          : getDefaultFilename(fmt, environment));

      await pullProject(
        {
          projectId: projectConfig.projectId,
          organizationId: projectConfig.organizationId,
          environment,
          fileProtection: activeEntry?.fileProtection,
        },
        outputPath,
        options
      );
    } catch (err) {
      await handleError(err);
    }
  });

async function pullAllProjects(options: {
  force?: boolean;
  format?: string;
  dryRun?: boolean;
  files?: boolean;
}): Promise<void> {
  const configV2 = readProjectConfigV2();
  if (!configV2) throw notInitialized();

  checkTrackedFiles();

  const outputPaths = configV2.projects.map((project) =>
    getEnvPathForEnvironment(project.environment)
  );
  const hasUniqueOutputPaths = new Set(outputPaths).size === outputPaths.length;
  const canPullConcurrently =
    !process.stdout.isTTY &&
    !options.files &&
    Boolean(options.force || options.dryRun) &&
    hasUniqueOutputPaths;

  const pullConfiguredProject = async (
    project: ProjectEntry
  ): Promise<boolean> => {
    const outputPath = getEnvPathForEnvironment(project.environment);
    const displayName = project.projectName || project.projectId;

    console.log();
    console.log(
      chalk.bold(
        `Pulling "${displayName}" (${project.environment}) → ${outputPath}`
      )
    );

    try {
      await pullProject(
        {
          projectId: project.projectId,
          organizationId: project.organizationId,
          environment: project.environment,
          fileProtection: project.fileProtection,
        },
        outputPath,
        options
      );
      return true;
    } catch (err) {
      if (err instanceof CLIError && err.code === ErrorCodes.NEEDS_INPUT) {
        throw err;
      }
      if (err instanceof Error) {
        error(`  Failed: ${err.message}`);
      }
      return false;
    }
  };

  const results = canPullConcurrently
    ? await Promise.all(configV2.projects.map(pullConfiguredProject))
    : await configV2.projects.reduce<Promise<boolean[]>>(
        (resultsPromise, project) =>
          resultsPromise.then((orderedResults) =>
            pullConfiguredProject(project).then((pulled) => {
              orderedResults.push(pulled);
              return orderedResults;
            })
          ),
        Promise.resolve([])
      );

  let totalPulled = 0;
  for (const pulled of results) {
    if (pulled) totalPulled += 1;
  }
  const totalFailed = results.length - totalPulled;

  console.log();
  if (totalFailed === 0) {
    success(`Pulled ${totalPulled} project${totalPulled !== 1 ? "s" : ""}`);
  } else {
    warning(
      `Pulled ${totalPulled}/${totalPulled + totalFailed} projects. ${totalFailed} failed.`
    );
    process.exitCode = 1;
  }
}

async function pullSingleProject(
  project: ProjectEntry,
  options: {
    env?: string;
    file?: string;
    force?: boolean;
    format?: string;
    prefix?: string;
    dryRun?: boolean;
    files?: boolean;
  }
): Promise<void> {
  checkTrackedFiles();

  const environment = pickEnvironment(options.env, project.environment);
  const fmt = (options.format || "env") as FormatType;
  const outputPath =
    options.file ||
    (fmt === "env"
      ? getEnvPathForEnvironment(environment)
      : getDefaultFilename(fmt, environment));

  await pullProject(
    {
      projectId: project.projectId,
      organizationId: project.organizationId,
      environment,
      fileProtection: project.fileProtection,
    },
    outputPath,
    options
  );
}

async function pullSecretFiles(
  projectId: string,
  environment: string,
  force?: boolean,
  dryRun?: boolean
): Promise<boolean> {
  const client = createAPIClient();
  const files = await client.listSecretFiles(projectId, environment);
  if (files.length === 0) return true;

  const root = process.cwd();
  const statusEntries = await Promise.all(
    files.map(async (file): Promise<[string, FileStatus]> => [
      file._id,
      await statusOf(file, root),
    ])
  );
  const statuses = new Map(statusEntries);

  if (dryRun) {
    console.log();
    info(`${files.length} secret file(s) for ${environment}:`);
    for (const file of files) {
      const status = statuses.get(file._id) ?? "modified";
      const label =
        status === "in-sync" && !modeMatches(root, file.path, file.mode)
          ? "wrong-mode"
          : status;
      console.log(`    ${label.padEnd(10)} ${file.path}`);
    }
    return true;
  }

  const conflicts: typeof files = [];
  for (const file of files) {
    if (statuses.get(file._id) === "modified") conflicts.push(file);
  }
  if (conflicts.length > 0 && !force) {
    console.log();
    warning(
      "Secret files skipped — these local copies differ from the server:"
    );
    for (const file of conflicts) console.log(`    ${file.path}`);
    info("Re-run with --force to replace them.");
    return false;
  }

  ignoreSecretFilePaths(
    root,
    files.map((f) => f.path)
  );

  console.log();
  const filesToWrite: typeof files = [];
  for (const file of files) {
    if (statuses.get(file._id) === "in-sync") {
      if (!modeMatches(root, file.path, file.mode)) {
        applyMode(root, file.path, file.mode);
      }
    } else {
      filesToWrite.push(file);
    }
  }

  await Promise.all(
    filesToWrite.map(async (file) => {
      const content = await client.getSecretFileContent(file._id);
      await writeSecretFile(
        root,
        content.path,
        Buffer.from(content.content, "base64"),
        content.mode
      );
    })
  );

  for (const file of filesToWrite) {
    console.log(`  ${chalk.green("✓")} ${file.path}  ${file.mode}`);
  }
  const written = filesToWrite.length;
  success(
    `${written} secret file${written === 1 ? "" : "s"} written, ${files.length - written} unchanged`
  );
  return true;
}

async function pullProject(
  project: {
    projectId: string;
    organizationId: string;
    environment: string;
    fileProtection?: FileProtection;
  },
  outputPath: string,
  options: {
    env?: string;
    file?: string;
    force?: boolean;
    format?: string;
    prefix?: string;
    dryRun?: boolean;
    files?: boolean;
  }
): Promise<void> {
  await pullProjectVariables(project, outputPath, options);

  if (options.files) {
    const ok = await pullSecretFiles(
      project.projectId,
      project.environment,
      options.force,
      options.dryRun
    );
    if (!ok) {
      throw new Error(
        "Secret files were not written — local copies differ from the server. Re-run with --force."
      );
    }
  }
}

async function pullProjectVariables(
  project: {
    projectId: string;
    organizationId: string;
    environment: string;
    fileProtection?: FileProtection;
  },
  outputPath: string,
  options: {
    force?: boolean;
    format?: string;
    prefix?: string;
    dryRun?: boolean;
  }
): Promise<void> {
  const api = createAPIClient();

  let meta: CliVariablesMeta | undefined;

  const variables = await withSpinner(
    `Fetching ${chalk.bold(project.environment)} variables...`,
    async () => {
      const response = await api.listVariables(
        project.projectId,
        project.environment,
        project.organizationId
      );
      meta = response.meta;
      return response.variables;
    }
  );

  if (meta?.scopeRestricted && meta.environmentScope?.length) {
    info(
      `Your access is scoped to ${meta.environmentScope.join(", ")}; variables in other environments are withheld.`
    );
  }

  if (variables.length === 0) {
    warning(`No variables found for ${project.environment} environment.`);
    return;
  }

  const remoteVars: Record<string, string> = {};
  for (const variable of variables) {
    remoteVars[variable.key] = variable.value;
  }

  const localVars = readEnvFile(outputPath) || {};

  const diffResult = diffEnvVars(remoteVars, localVars);
  const hasChanges =
    Object.keys(diffResult.added).length > 0 ||
    Object.keys(diffResult.removed).length > 0 ||
    Object.keys(diffResult.changed).length > 0;

  if (!hasChanges) {
    success("Local file is up to date.");
    return;
  }

  console.log();
  console.log(chalk.bold("Changes:"));
  console.log();
  showDiff(diffResult.added, diffResult.removed, diffResult.changed);
  console.log();

  if (options.dryRun) {
    info("Dry run - no changes written.");
    return;
  }

  if (!options.force && Object.keys(localVars).length > 0) {
    const { proceed } = await ask(
      "Pass --force to overwrite it, or --dry-run to only see the changes."
    )([
      {
        type: "confirm",
        name: "proceed",
        message: `Overwrite ${outputPath}?`,
        default: true,
      },
    ]);

    if (!proceed) {
      info("Pull cancelled.");
      return;
    }
  }

  try {
    const fs = await import("node:fs");
    if (fs.existsSync(outputPath)) {
      fs.chmodSync(outputPath, 0o644);
    }
  } catch {}

  const fmt = (options.format || "env") as FormatType;
  if (fmt === "env") {
    const comments: Record<string, string> = {};
    for (const variable of variables) {
      if (variable.description) {
        comments[variable.key] = variable.description;
      }
    }
    writeEnvFile(outputPath, remoteVars, { sort: true, comments });
  } else {
    const fs = await import("node:fs");
    const output = serialize(remoteVars, fmt, {
      projectName: project.projectId,
      environment: project.environment,
      prefix: options.prefix,
    });
    fs.writeFileSync(outputPath, output, "utf-8");
  }

  const access = accessFromMeta(meta, variables);
  const protection = project.fileProtection ?? "auto";
  applyFileProtection(outputPath, access, protection);

  success(
    `Downloaded ${variables.length} variables to ${chalk.bold(outputPath)}`
  );

  if (meta?.grantOnly) {
    info(
      "You have grant-only access to this project. You only see variables explicitly shared with you."
    );
  }

  const writable =
    protection === "never" ||
    (protection !== "always" && isFileWritable(access));
  if (!writable) {
    info(
      `File is read-only (your role: ${formatRoleLabel(access.role)}${
        access.assigned ? "" : ", not assigned to this project"
      }).`
    );
  }

  console.log();
  console.log(chalk.dim(`  Added:   ${Object.keys(diffResult.added).length}`));
  console.log(
    chalk.dim(`  Changed: ${Object.keys(diffResult.changed).length}`)
  );
  console.log(
    chalk.dim(`  Removed: ${Object.keys(diffResult.removed).length}`)
  );
}

function checkTrackedFiles(): void {
  const trackedFiles = getTrackedEnvFiles();
  if (trackedFiles.length > 0) {
    error("Security risk: .env files are tracked by git!");
    console.log();
    for (const file of trackedFiles) {
      console.log(chalk.red(`  tracked: ${file}`));
    }
    console.log();
    console.log(
      chalk.yellow(
        "  Run the following to untrack them (without deleting the files):"
      )
    );
    for (const file of trackedFiles) {
      console.log(chalk.cyan(`    git rm --cached ${file}`));
    }
    console.log();
    process.exit(1);
  }
}
