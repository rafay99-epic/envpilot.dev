import { Command } from "commander";
import chalk from "chalk";
import { ask, canPrompt } from "../lib/prompt.js";
import { info, passOneOf, success, warning, withSpinner } from "../lib/ui.js";
import { createAPIClient } from "../lib/api.js";
import { orgUnifiedRole, setUpWorktrees } from "./init.js";
import {
  isAuthenticated,
  setActiveOrganizationId,
  setActiveProjectId,
  setUnifiedRole,
} from "../lib/config.js";
import {
  addToGitignore,
  ensureEnvInGitignore,
  hasProjectConfig,
  writeProjectConfigV2,
} from "../lib/project-config.js";
import {
  CLIError,
  ErrorCodes,
  handleError,
  notAuthenticated,
} from "../lib/errors.js";
import {
  environmentSchema,
  type Environment,
  type Organization,
  type Project,
} from "../types/index.js";

type CreateOptions = {
  organization?: string;
  slug?: string;
  description?: string;
  env: string;
  link: boolean;
  json?: boolean;
};

/**
 * The organization to create in: the one named, else the only one. With
 * several and none named, a person is asked; a script or agent gets the list.
 */
export async function pickOrganization(
  organizations: readonly Organization[],
  wanted: string | undefined,
  ask: ((choices: readonly Organization[]) => Promise<string>) | null
): Promise<Organization> {
  const slugs = organizations.map((org) => org.slug).join(", ");
  if (wanted) {
    const match = organizations.find(
      (org) => org._id === wanted || org.slug === wanted
    );
    if (match) return match;
    throw new CLIError(
      `Organization not found: ${wanted}`,
      ErrorCodes.INVALID_INPUT,
      slugs ? `Yours: ${slugs}` : undefined
    );
  }
  if (organizations.length === 0) {
    throw new CLIError(
      "You are not in an organization yet.",
      ErrorCodes.INVALID_INPUT,
      "Create one in the dashboard first."
    );
  }
  if (organizations.length === 1) return organizations[0];
  if (!ask) {
    throw new CLIError(
      "You are in several organizations. Say which one.",
      ErrorCodes.INVALID_INPUT,
      `Add --organization with one of: ${slugs}`
    );
  }
  const id = await ask(organizations);
  return organizations.find((org) => org._id === id) ?? organizations[0];
}

async function askOrganization(
  organizations: readonly Organization[]
): Promise<string> {
  const { orgId } = await ask(passOneOf("-o", organizations))([
    {
      type: "list",
      name: "orgId",
      message: "Create it in which organization?",
      choices: organizations.map((org) => ({ name: org.name, value: org._id })),
    },
  ]);
  return orgId;
}

type LinkResult = "linked" | "kept" | "failed" | "skipped";

/** Link the directory, unless it already has a link: that is a working setup. */
function linkDirectory(
  project: Project,
  organization: Organization,
  environment: Environment
): LinkResult {
  if (hasProjectConfig()) return "kept";
  ensureEnvInGitignore();
  writeProjectConfigV2({
    version: 1,
    activeProjectId: project._id,
    projects: [
      {
        projectId: project._id,
        organizationId: organization._id,
        projectName: project.name,
        organizationName: organization.name,
        environment,
      },
    ],
  });
  addToGitignore();
  // Linked from here on. The active project is only a default for commands run
  // elsewhere, so failing to save it does not undo the link.
  try {
    setActiveOrganizationId(organization._id);
    setActiveProjectId(project._id);
    setUnifiedRole(orgUnifiedRole(organization));
  } catch {
    // `envpilot switch` sets it again.
  }
  return "linked";
}

async function createProject(
  name: string,
  options: CreateOptions
): Promise<void> {
  if (!isAuthenticated()) throw notAuthenticated();
  const environment = environmentSchema.safeParse(options.env);
  if (!environment.success) {
    throw new CLIError(
      `Unknown environment: ${options.env}`,
      ErrorCodes.INVALID_INPUT,
      "Use development, staging or production."
    );
  }

  const api = createAPIClient();
  const canAsk = canPrompt() && !options.json;
  const organization = await pickOrganization(
    await api.listOrganizations(),
    options.organization,
    canAsk ? askOrganization : null
  );
  const create = () =>
    api.createProject({
      organizationId: organization._id,
      name,
      slug: options.slug,
      description: options.description,
    });
  const project: Project = options.json
    ? await create()
    : await withSpinner("Creating project...", create);

  // The project exists from here on, so a link that fails is reported next to
  // it: failing the whole command would send the caller back to create it again.
  let link: LinkResult = "skipped";
  let linkError: string | undefined;
  try {
    if (options.link)
      link = linkDirectory(project, organization, environment.data);
  } catch (err) {
    link = "failed";
    linkError = err instanceof Error ? err.message : String(err);
  }
  const linkCommand = `envpilot init${link === "kept" ? " --add" : ""} -o ${organization.slug} -p ${project.slug || project._id} -e ${environment.data}`;

  if (options.json) {
    // stdout carries the JSON alone.
    if (link === "linked") setUpWorktrees({ quiet: true });
    console.log(
      JSON.stringify({
        id: project._id,
        name: project.name,
        slug: project.slug,
        organization: organization.slug,
        link,
        ...(linkError ? { linkError, linkCommand } : {}),
      })
    );
    return;
  }
  success(
    `Created ${chalk.bold(project.name)} (${project.slug || project._id}) in ${organization.name}`
  );
  if (link === "linked") {
    info(`This directory is now linked to it (${environment.data}).`);
    console.log(
      `  ${chalk.cyan("envpilot push")}     Upload your local .env to it`
    );
    setUpWorktrees();
  } else if (link !== "skipped") {
    if (linkError) warning(`Could not link this directory: ${linkError}`);
    else {
      info(
        "This directory is already linked to another project, so its link is unchanged."
      );
    }
    console.log(`  ${chalk.cyan(linkCommand)}  Link this one`);
  }
}

export const projectsCommand = new Command("projects").description(
  "Create projects"
);

projectsCommand
  .command("create")
  .description("Create a project and link this directory to it")
  .argument("<name>", "Project name")
  .option(
    "-o, --organization <id-or-slug>",
    "Organization (needed when you are in several and not at a terminal)"
  )
  .option("--slug <slug>", "URL slug (default: made from the name)")
  .option("-d, --description <text>", "What the project is")
  .option(
    "-e, --env <environment>",
    "Default environment for the link",
    "development"
  )
  .option("--no-link", "Do not link this directory")
  .option("--json", "Print the new project as JSON and never prompt")
  .action(async (name: string, options: CreateOptions) => {
    try {
      await createProject(name, options);
    } catch (err) {
      await handleError(err);
    }
  });
