import { Command } from "commander";
import chalk from "chalk";
import { ask } from "../lib/prompt.js";
import {
  success,
  error,
  withSpinner,
  formatProjectRole,
  roleNotice,
  projectRoleNotice,
  projectChoices,
  passOneOf,
} from "../lib/ui.js";
import { createAPIClient } from "../lib/api.js";
import {
  isAuthenticated,
  getActiveOrganizationId,
  setActiveOrganizationId,
  setActiveProjectId,
  setUnifiedRole,
} from "../lib/config.js";
import {
  formatRoleLabel,
  normalizeOrgRole,
  type OrgRole,
} from "../lib/roles.js";
import {
  readProjectConfig,
  readProjectConfigV2,
  writeProjectConfigV2,
  writeProjectConfig,
  updateProjectConfig,
  setActiveProjectInConfig,
} from "../lib/project-config.js";
import {
  notAuthenticated,
  notInitialized,
  invalidInput,
  unknownProject,
  organizationNotFound,
  projectNotFound,
  handleError,
} from "../lib/errors.js";
import { pickEnvironment } from "../lib/validators.js";
import type { Organization } from "../types/index.js";

const KINDS: Record<string, "env" | "project" | "organization"> = {
  env: "env",
  environment: "env",
  project: "project",
  org: "organization",
  organization: "organization",
};

const SWITCH_FLAGS = "Pass -e, -p, -o or --active.";

/** Resolve an organization's unified role from its additive/legacy fields. */
function orgUnifiedRole(org: Organization): OrgRole {
  return normalizeOrgRole(org.unifiedRole ?? org.role);
}

export const switchCommand = new Command("switch")
  .description("Switch project, environment, or active linked project")
  .argument("[target]", "project slug or environment name")
  .argument("[name]", "the name, after `environment`, `project` or `org`")
  .option("-o, --organization <id>", "Switch organization")
  .option("-p, --project <id>", "Switch project")
  .option(
    "-e, --env <environment>",
    "Switch environment (development, staging, production)"
  )
  .option("--active <name-or-id>", "Set a linked project as active")
  .action(async (first, name, options) => {
    try {
      let target = first;
      if (name) {
        const kind = Object.hasOwn(KINDS, first) ? KINDS[first] : undefined;
        if (!kind) {
          throw invalidInput(
            `Unexpected "${name}". Usage: envpilot switch [environment|project|org] <name>`
          );
        }
        options[kind] = name;
        target = undefined;
      }

      if (!isAuthenticated()) {
        throw notAuthenticated();
      }

      const api = createAPIClient();
      const projectConfig = readProjectConfig();

      // Handle --active: switch active project among linked projects
      if (options.active) {
        const configV2 = readProjectConfigV2();
        if (!configV2 || configV2.projects.length < 2) {
          error(
            "No multiple projects linked. Use `envpilot init --add` to link another project."
          );
          process.exit(1);
        }

        const target = configV2.projects.find(
          (p) =>
            p.projectId === options.active ||
            p.projectName.toLowerCase() === options.active.toLowerCase()
        );

        if (!target) {
          throw unknownProject(configV2, options.active);
        }

        const updated = setActiveProjectInConfig(configV2, target.projectId);
        writeProjectConfigV2(updated);
        setActiveProjectId(target.projectId);
        setActiveOrganizationId(target.organizationId);

        success(
          `Active project: ${chalk.bold(target.projectName || target.projectId)}`
        );
        return;
      }

      // Handle environment switch
      if (
        options.env ||
        (target && ["development", "staging", "production"].includes(target))
      ) {
        const environment = pickEnvironment(
          options.env ?? target,
          "development"
        );
        if (!projectConfig) throw notInitialized();

        updateProjectConfig({ environment });
        success(`Switched to ${chalk.bold(environment)} environment`);
        return;
      }

      // Handle organization switch
      if (options.organization && !options.project) {
        const organizations = await withSpinner(
          "Fetching organizations...",
          async () => {
            return api.listOrganizations();
          }
        );

        const org = organizations.find(
          (o) =>
            o._id === options.organization || o.slug === options.organization
        );

        if (!org) {
          throw organizationNotFound(organizations, options.organization);
        }

        setActiveOrganizationId(org._id);
        setUnifiedRole(orgUnifiedRole(org));

        success(`Switched to organization: ${chalk.bold(org.name)}`);
        console.log(
          chalk.dim(`  Role: ${formatRoleLabel(orgUnifiedRole(org))}`)
        );
        roleNotice(orgUnifiedRole(org));
        return;
      }

      // Handle project switch
      if (options.project || target) {
        const projectIdentifier = options.project || target;
        let named: Organization | undefined;
        if (options.organization) {
          const organizations = await withSpinner(
            "Fetching organizations...",
            () => api.listOrganizations()
          );
          named = organizations.find(
            (o) =>
              o._id === options.organization || o.slug === options.organization
          );
          if (!named) {
            throw organizationNotFound(organizations, options.organization);
          }
        }

        // Check if it's already a linked project
        const configV2 = readProjectConfigV2();
        if (configV2) {
          const linked = configV2.projects.find(
            (p) =>
              (!named || p.organizationId === named._id) &&
              (p.projectId === projectIdentifier ||
                p.projectName.toLowerCase() === projectIdentifier.toLowerCase())
          );
          if (linked) {
            // Already linked — just set as active
            const updated = setActiveProjectInConfig(
              configV2,
              linked.projectId
            );
            writeProjectConfigV2(updated);
            if (named) setUnifiedRole(orgUnifiedRole(named));
            setActiveProjectId(linked.projectId);
            setActiveOrganizationId(linked.organizationId);
            success(
              `Switched to project: ${chalk.bold(linked.projectName || linked.projectId)}`
            );
            return;
          }
        }

        // Not linked — fetch from API and replace active project entry
        let organizationId =
          named?._id ??
          projectConfig?.organizationId ??
          getActiveOrganizationId();

        if (!organizationId) {
          const organizations = await withSpinner(
            "Fetching organizations...",
            async () => {
              return api.listOrganizations();
            }
          );

          if (organizations.length === 0) {
            error("No organizations found.");
            process.exit(1);
          }

          if (organizations.length === 1) {
            organizationId = organizations[0]._id;
            named = organizations[0];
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
            organizationId = orgId;
            named = organizations.find((o) => o._id === orgId);
          }
        }

        const projects = await withSpinner("Fetching projects...", async () => {
          return api.listProjects(organizationId!);
        });

        const project = projects.find(
          (p) => p._id === projectIdentifier || p.slug === projectIdentifier
        );

        if (!project) {
          throw projectNotFound(projects, projectIdentifier);
        }

        if (named) setUnifiedRole(orgUnifiedRole(named));
        setActiveProjectId(project._id);
        setActiveOrganizationId(organizationId!);

        const environment = projectConfig?.environment || "development";

        writeProjectConfig({
          projectId: project._id,
          projectName: project.name,
          organizationId: organizationId!,
          environment,
        });

        success(`Switched to project: ${chalk.bold(project.name)}`);
        if (project.projectRole) {
          console.log(
            chalk.dim(
              `  Project role: ${formatProjectRole(project.projectRole)}`
            )
          );
          projectRoleNotice(project.projectRole);
        }
        return;
      }

      // Interactive mode - no arguments provided
      if (
        !target &&
        !options.project &&
        !options.organization &&
        !options.env &&
        !options.active
      ) {
        const configV2 = readProjectConfigV2();
        const hasMultipleProjects = configV2 && configV2.projects.length > 1;

        const choices = [];
        if (hasMultipleProjects) {
          choices.push({
            name: "Active project",
            value: "active",
          });
        }
        choices.push(
          { name: "Environment", value: "environment" },
          { name: "Project", value: "project" },
          { name: "Organization", value: "organization" }
        );

        const { switchType } = await ask(
          "Name what to switch to: an environment or project, or pass -o, -p, -e or --active."
        )([
          {
            type: "list",
            name: "switchType",
            message: "What would you like to switch?",
            choices,
          },
        ]);

        if (switchType === "active" && configV2) {
          const { projectId } = await ask(SWITCH_FLAGS)([
            {
              type: "list",
              name: "projectId",
              message: "Select active project:",
              choices: configV2.projects.map((p) => {
                const isActive = p.projectId === configV2.activeProjectId;
                return {
                  name: `${p.projectName || p.projectId} (${p.environment})${isActive ? chalk.green(" *current") : ""}`,
                  value: p.projectId,
                };
              }),
              default: configV2.activeProjectId,
            },
          ]);

          const selected = configV2.projects.find(
            (p) => p.projectId === projectId
          )!;
          const updated = setActiveProjectInConfig(configV2, projectId);
          writeProjectConfigV2(updated);
          setActiveProjectId(projectId);
          setActiveOrganizationId(selected.organizationId);
          success(
            `Active project: ${chalk.bold(selected.projectName || selected.projectId)}`
          );
          return;
        }

        if (switchType === "environment") {
          if (!projectConfig) throw notInitialized();

          const { environment } = await ask(SWITCH_FLAGS)([
            {
              type: "list",
              name: "environment",
              message: "Select environment:",
              choices: [
                { name: "Development", value: "development" },
                { name: "Staging", value: "staging" },
                { name: "Production", value: "production" },
              ],
              default: projectConfig.environment,
            },
          ]);

          updateProjectConfig({ environment });
          success(`Switched to ${chalk.bold(environment)} environment`);
          return;
        }

        if (switchType === "organization" || switchType === "project") {
          const organizations = await withSpinner(
            "Fetching organizations...",
            async () => {
              return api.listOrganizations();
            }
          );

          if (organizations.length === 0) {
            error("No organizations found.");
            process.exit(1);
          }

          const { orgId } = await ask(passOneOf("-o", organizations))([
            {
              type: "list",
              name: "orgId",
              message: "Select an organization:",
              choices: organizations.map((org) => ({
                name: `${org.name} ${org.tier === "pro" ? chalk.green("(Pro)") : chalk.dim("(Free)")}`,
                value: org._id,
              })),
              default: projectConfig?.organizationId,
            },
          ]);

          if (switchType === "organization") {
            setActiveOrganizationId(orgId);
            const org = organizations.find((o) => o._id === orgId)!;
            setUnifiedRole(orgUnifiedRole(org));
            success(`Switched to organization: ${chalk.bold(org.name)}`);
            console.log(
              chalk.dim(`  Role: ${formatRoleLabel(orgUnifiedRole(org))}`)
            );
            roleNotice(orgUnifiedRole(org));
            return;
          }

          const selectedOrg = organizations.find((o) => o._id === orgId);

          const projects = await withSpinner(
            "Fetching projects...",
            async () => {
              return api.listProjects(orgId);
            }
          );

          if (projects.length === 0) {
            error("No projects found in this organization.");
            process.exit(1);
          }

          const { projectId } = await ask(SWITCH_FLAGS)([
            {
              type: "list",
              name: "projectId",
              message: "Select a project:",
              choices: projectChoices(projects),
              default: projectConfig?.projectId,
            },
          ]);

          const project = projects.find((p) => p._id === projectId)!;
          const environment = projectConfig?.environment || "development";

          if (selectedOrg) setUnifiedRole(orgUnifiedRole(selectedOrg));
          setActiveProjectId(projectId);
          setActiveOrganizationId(orgId);

          writeProjectConfig({
            projectId,
            projectName: project.name,
            organizationId: orgId,
            environment,
          });

          success(`Switched to project: ${chalk.bold(project.name)}`);
          if (project.projectRole) {
            console.log(
              chalk.dim(
                `  Project role: ${formatProjectRole(project.projectRole)}`
              )
            );
            projectRoleNotice(project.projectRole);
          }
        }
      }
    } catch (err) {
      await handleError(err);
    }
  });
