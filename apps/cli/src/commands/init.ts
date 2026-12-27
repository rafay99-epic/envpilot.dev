import { Command } from "commander";
import chalk from "chalk";
import { ask, canPrompt } from "../lib/prompt.js";
import {
  success,
  error,
  info,
  warning,
  withSpinner,
  projectChoices,
  passOneOf,
} from "../lib/ui.js";
import { createAPIClient } from "../lib/api.js";
import {
  isAuthenticated,
  getUnifiedRole,
  setActiveOrganizationId,
  setActiveProjectId,
  setUnifiedRole,
} from "../lib/config.js";
import {
  normalizeOrgRole,
  formatRoleLabel,
  roleLevel,
  ROLE_LEVEL,
} from "../lib/roles.js";
import {
  hasProjectConfig,
  readProjectConfigV2,
  writeProjectConfigV2,
  addProjectToConfig,
  addToGitignore,
  ensureEnvInGitignore,
  getTrackedEnvFiles,
  unlinkedMainCheckout,
} from "../lib/project-config.js";
import { getEnvPathForEnvironment } from "../lib/env-file.js";
import {
  installWorktreeHook,
  worktreeHookState,
  WORKTREE_HOOK_LINE,
} from "../lib/commit-guard.js";
import { notAuthenticated, handleError } from "../lib/errors.js";
import type {
  Organization,
  Project,
  Environment,
  ProjectConfigV2,
} from "../types/index.js";
import type { OrgRole } from "../lib/roles.js";

/**
 * Resolve an organization's unified role, preferring the additive unifiedRole
 * field the server now returns and falling back to the legacy role string.
 */
export function orgUnifiedRole(org: Organization): OrgRole {
  const unified = (org as Organization & { unifiedRole?: string | null })
    .unifiedRole;
  return normalizeOrgRole(unified ?? org.role);
}

export const initCommand = new Command("init")
  .description("Initialize Envpilot in the current directory")
  .option("-o, --organization <id>", "Organization ID")
  .option("-p, --project <id>", "Project ID")
  .option(
    "-e, --environment <env>",
    "Default environment (development, staging, production)"
  )
  .option("-f, --force", "Overwrite existing configuration")
  .option("--add", "Add another project to existing config")
  .action(async (options) => {
    try {
      if (!isAuthenticated()) {
        throw notAuthenticated();
      }

      const existingConfig = readProjectConfigV2();

      // --add: add another project to existing config
      if (options.add) {
        if (!existingConfig) {
          error("No existing config. Run `envpilot init` first.");
          process.exit(1);
        }
        await addProject(existingConfig, options);
        return;
      }

      // Existing config without --add or --force
      if (hasProjectConfig() && !options.force) {
        warning("This directory is already initialized with Envpilot.");
        const { proceed } = await ask("Pass --force to replace the link.")([
          {
            type: "confirm",
            name: "proceed",
            message: "Do you want to reinitialize?",
            default: false,
          },
        ]);

        if (!proceed) {
          info("Initialization cancelled.");
          return;
        }
      }

      // Fresh init or reinitialize
      const { selectedOrg, selectedProject, selectedEnvironment } =
        await selectOrgProjectEnv(options);

      writeProjectConfigV2({
        version: 1 as const,
        activeProjectId: selectedProject._id,
        projects: [
          {
            projectId: selectedProject._id,
            organizationId: selectedOrg._id,
            projectName: selectedProject.name,
            organizationName: selectedOrg.name,
            environment: selectedEnvironment,
          },
        ],
      });

      setActiveOrganizationId(selectedOrg._id);
      setActiveProjectId(selectedProject._id);
      setUnifiedRole(orgUnifiedRole(selectedOrg));

      ensureEnvInGitignore();
      addToGitignore();
      warnTrackedFiles();
      setUpWorktrees();

      console.log();
      success("Project initialized!");
      printPostInit(selectedOrg, selectedProject);
    } catch (err) {
      await handleError(err);
    }
  });

async function addProject(
  existingConfig: ProjectConfigV2,
  options: {
    organization?: string;
    project?: string;
    environment?: string;
  }
): Promise<void> {
  const api = createAPIClient();

  // Role gate — linking multiple projects requires team-lead level or above
  // (owners, project managers, team leads). Developers are blocked.
  let role: OrgRole = getUnifiedRole();

  if (roleLevel(role) < ROLE_LEVEL.team_lead) {
    // Verify against the API in case the cached role is stale.
    const orgs = await withSpinner("Checking permissions...", async () => {
      return api.listOrganizations();
    });

    const freshOrg = orgs.find(
      (o) => o._id === existingConfig.projects[0]?.organizationId
    );

    if (freshOrg) {
      role = orgUnifiedRole(freshOrg);
      setUnifiedRole(role);
    }

    if (roleLevel(role) < ROLE_LEVEL.team_lead) {
      error(
        `Only team leads and above can link multiple projects (your role: ${formatRoleLabel(role)}).`
      );
      info("Unlink the current project first with `envpilot unlink`.");
      process.exit(1);
    }
  }

  const { selectedOrg, selectedProject, selectedEnvironment } =
    await selectOrgProjectEnv(options);

  // Check if already linked
  if (
    existingConfig.projects.some((p) => p.projectId === selectedProject._id)
  ) {
    error(`"${selectedProject.name}" is already linked.`);
    process.exit(1);
  }

  // Warn about environment conflict
  const envFile = getEnvPathForEnvironment(selectedEnvironment);
  const conflicting = existingConfig.projects.find(
    (p) => p.environment === selectedEnvironment
  );
  if (conflicting) {
    warning(
      `"${conflicting.projectName || conflicting.projectId}" already syncs to ${envFile} (${selectedEnvironment}). ` +
        `Both projects will write to the same file — consider using a different environment.`
    );
  }

  const newEntry = {
    projectId: selectedProject._id,
    organizationId: selectedOrg._id,
    projectName: selectedProject.name,
    organizationName: selectedOrg.name,
    environment: selectedEnvironment,
  };

  let updatedConfig = addProjectToConfig(existingConfig, newEntry);

  // Ask if this should be the active project
  const setActive =
    canPrompt() &&
    (
      await ask("Run `envpilot switch --active` afterwards.")([
        {
          type: "confirm",
          name: "setActive",
          message: `Set "${selectedProject.name}" as the active project?`,
          default: false,
        },
      ])
    ).setActive;

  if (setActive) {
    updatedConfig = {
      ...updatedConfig,
      activeProjectId: selectedProject._id,
    };
    setActiveProjectId(selectedProject._id);
    setActiveOrganizationId(selectedOrg._id);
  }

  // Backfill empty names on existing entries
  updatedConfig = backfillNames(updatedConfig);

  writeProjectConfigV2(updatedConfig);

  console.log();
  success(`Added "${selectedProject.name}" to linked projects!`);
  console.log(
    chalk.dim(`  ${existingConfig.projects.length + 1} projects now linked`)
  );
  console.log();
  console.log("Next steps:");
  console.log(
    `  ${chalk.cyan("envpilot pull --all")}         Pull all projects`
  );
  console.log(
    `  ${chalk.cyan(`envpilot pull --project "${selectedProject.name}"`)}  Pull this project`
  );
  console.log(
    `  ${chalk.cyan("envpilot list linked")}        See all linked projects`
  );
  console.log();
}

export async function selectOrgProjectEnv(options: {
  organization?: string;
  project?: string;
  environment?: string;
}): Promise<{
  selectedOrg: Organization;
  selectedProject: Project;
  selectedEnvironment: Environment;
}> {
  const api = createAPIClient();

  // Get organizations
  const organizations = await withSpinner(
    "Fetching organizations...",
    async () => {
      return api.listOrganizations();
    }
  );

  if (organizations.length === 0) {
    error("No organizations found. Please create an organization first.");
    process.exit(1);
  }

  // Select organization
  let selectedOrg: Organization;

  if (options.organization) {
    const org = organizations.find(
      (o) => o._id === options.organization || o.slug === options.organization
    );
    if (!org) {
      error(`Organization not found: ${options.organization}`);
      process.exit(1);
    }
    selectedOrg = org;
  } else if (organizations.length === 1) {
    selectedOrg = organizations[0];
    info(`Using organization: ${chalk.bold(selectedOrg.name)}`);
  } else {
    const { orgId } = await ask(passOneOf("-o", organizations))([
      {
        type: "list",
        name: "orgId",
        message: "Select an organization:",
        choices: organizations.map((org) => ({
          name: `${org.name} ${org.tier === "pro" ? chalk.green("(Pro)") : chalk.dim("(Free)")}`,
          value: org._id,
        })),
      },
    ]);
    selectedOrg = organizations.find((o) => o._id === orgId)!;
  }

  // Get projects
  const projects = await withSpinner("Fetching projects...", async () => {
    return api.listProjects(selectedOrg._id);
  });

  if (projects.length === 0) {
    error("No projects found.");
    info('Create one with `envpilot projects create "My App"`.');
    process.exit(1);
  }

  // Select project
  let selectedProject: Project;

  if (options.project) {
    const project = projects.find(
      (p) => p._id === options.project || p.slug === options.project
    );
    if (!project) {
      error(`Project not found: ${options.project}`);
      process.exit(1);
    }
    selectedProject = project;
  } else if (projects.length === 1) {
    selectedProject = projects[0];
    info(`Using project: ${chalk.bold(selectedProject.name)}`);
  } else {
    const { projectId } = await ask(passOneOf("-p", projects))([
      {
        type: "list",
        name: "projectId",
        message: "Select a project:",
        choices: projectChoices(projects),
      },
    ]);
    selectedProject = projects.find((p) => p._id === projectId)!;
  }

  // Select environment
  let selectedEnvironment: Environment = "development";

  if (options.environment) {
    if (
      !["development", "staging", "production"].includes(options.environment)
    ) {
      error(
        "Invalid environment. Must be: development, staging, or production"
      );
      process.exit(1);
    }
    selectedEnvironment = options.environment as Environment;
  } else {
    const { environment } = await ask(
      "Pass -e with one of: development, staging, production."
    )([
      {
        type: "list",
        name: "environment",
        message: "Select default environment:",
        choices: [
          { name: "Development", value: "development" },
          { name: "Staging", value: "staging" },
          { name: "Production", value: "production" },
        ],
        default: "development",
      },
    ]);
    selectedEnvironment = environment;
  }

  return { selectedOrg, selectedProject, selectedEnvironment };
}

function backfillNames(config: ProjectConfigV2): ProjectConfigV2 {
  // No-op if all names are already filled
  return config;
}

/** Give future git worktrees of this repo their secrets. */
export function setUpWorktrees({ quiet = false } = {}): void {
  const tell = quiet ? () => {} : info;
  try {
    const mainRoot = unlinkedMainCheckout();
    if (mainRoot) {
      tell(
        `Only this worktree is linked. To give new ones their secrets too, run \`envpilot init\` in ${mainRoot}.`
      );
      return;
    }
    const isNew = worktreeHookState().state !== "installed";
    const hook = installWorktreeHook();
    if (hook.state === "installed" && isNew) {
      tell(
        "New git worktrees of this repo will get these secrets by themselves."
      );
    } else if (hook.state === "manual" && !hook.isShell) {
      tell(
        `${hook.hookPath} is not a shell script. To give new git worktrees their secrets, call \`envpilot hook post-checkout\` from it with the arguments git passes.`
      );
    } else if (hook.state === "manual") {
      tell(
        `To give new git worktrees their secrets, add this line to ${hook.hookPath}:\n  ${chalk.cyan(WORKTREE_HOOK_LINE)}`
      );
    }
  } catch {
    // A convenience: `envpilot doctor` reports it if it is missing.
  }
}

function warnTrackedFiles(): void {
  const trackedFiles = getTrackedEnvFiles();
  if (trackedFiles.length > 0) {
    console.log();
    warning("Security risk: .env files are tracked by git!");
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
  }
}

function printPostInit(
  selectedOrg: Organization,
  selectedProject: Project
): void {
  console.log();
  console.log(chalk.dim("Configuration saved to .envpilot"));
  console.log(
    chalk.dim(`  Org role: ${formatRoleLabel(orgUnifiedRole(selectedOrg))}`)
  );
  // Under the unified model a developer's access can be scoped to specific
  // environments; surface that so the user knows what they can pull/push.
  const scope = selectedProject.environmentScope;
  if (scope && scope.length > 0) {
    console.log(chalk.dim(`  Environment scope: ${scope.join(", ")}`));
  }
  console.log();
  console.log("Next steps:");
  console.log(
    `  ${chalk.cyan("envpilot pull")}     Download environment variables`
  );
  console.log(
    `  ${chalk.cyan("envpilot push")}     Upload local .env to cloud`
  );
  console.log();
}
