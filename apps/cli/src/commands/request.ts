import { Command } from "commander";
import chalk from "chalk";
import { ask } from "../lib/prompt.js";
import { success, error, info, warning, withSpinner } from "../lib/ui.js";
import { createAPIClient, APIClient } from "../lib/api.js";
import { isAuthenticated, getUser } from "../lib/config.js";
import { readProjectConfigV2, resolveProject } from "../lib/project-config.js";
import {
  notAuthenticated,
  notInitialized,
  unknownProject,
  handleError,
} from "../lib/errors.js";
import {
  allowedRequestEnvironments,
  buildCreateVariableRequestBody,
  canSubmitRequests,
  buildEligibleRequestTargets,
  buildProjectChoices,
  formatRequestContextBanner,
  formatRequestSuccessMessage,
  formatRequestSummary,
  validateRequestDescription,
  validateRequestKey,
  validateRequestValue,
  type RequestTarget,
} from "../lib/variable-requests.js";
import type { ProjectEntry, VariablesMeta } from "../types/index.js";

type CliVariablesMeta = VariablesMeta & {
  role?: string | null;
  projectRole?: string | null;
};

const SCRIPTED =
  "Use `envpilot secrets set KEY=VALUE -e <environment>`: it files a request when your role cannot write.";

export const requestCommand = new Command("request")
  .description(
    "Request creation of a new environment variable (developers only — owners, project managers, and team leads create variables directly)"
  )
  .option(
    "--project <name-or-id>",
    "Submit the request for a specific linked project"
  )
  .action(async (options) => {
    try {
      if (!isAuthenticated()) {
        throw notAuthenticated();
      }

      const email = getUser()?.email ?? "unknown account";
      const api = createAPIClient();
      const projectPassed = Boolean(options.project);

      const defaultEntry = resolveDefaultEntry(options.project);

      let target: RequestTarget | null = null;
      let scope: string[] | null | undefined;

      if (defaultEntry) {
        const names = await resolveEntryNames(api, defaultEntry);
        const defaultTarget: RequestTarget = {
          projectId: defaultEntry.projectId,
          projectName: names.projectName,
          organizationId: defaultEntry.organizationId,
          organizationName: names.organizationName,
        };

        printBanner(email, defaultTarget);

        let useDefault = projectPassed;
        if (!projectPassed) {
          const { proceed } = await ask(SCRIPTED)<{ proceed: boolean }>([
            {
              type: "confirm",
              name: "proceed",
              message: "Request a variable for this project?",
              default: true,
            },
          ]);
          useDefault = proceed;
        }

        if (useDefault) {
          const meta = await fetchProjectMeta(api, defaultEntry);
          const eligible = canSubmitRequests({
            capabilities: meta?.capabilities,
            role: meta?.unifiedRole ?? meta?.role,
          });
          if (!eligible) {
            warning(
              "You have direct write access to this project. Use `envpilot push` or create the variable directly instead of submitting a request."
            );
            return;
          }
          target = defaultTarget;
          scope = meta?.environmentScope;
        }
      }

      if (!target) {
        const picked = await pickRequestTarget(api);
        if (!picked) {
          info(
            "You have direct write access in your projects — create variables from the dashboard."
          );
          process.exit(0);
        }
        target = picked;
        scope = picked.environmentScope;
        printBanner(email, target);
      }

      const envChoices = allowedRequestEnvironments(scope);
      if (envChoices.length === 0) {
        error(
          "Your assignment does not include any environments in this project."
        );
        process.exit(1);
      }

      const answers = await ask(SCRIPTED)<{
        key: string;
        value: string;
        description: string;
        environments: string[];
        isSensitive: boolean;
      }>([
        {
          type: "input",
          name: "key",
          message: "Variable key (e.g. API_SECRET):",
          validate: (input: string) => {
            const result = validateRequestKey(input);
            return result.valid || result.error;
          },
        },
        {
          type: "password",
          name: "value",
          message: "Variable value:",
          mask: "*",
          validate: (input: string) => {
            const result = validateRequestValue(input);
            return result.valid || result.error;
          },
        },
        {
          type: "input",
          name: "description",
          message: "Description (optional):",
          default: "",
          validate: (input: string) => {
            const result = validateRequestDescription(input);
            return result.valid || result.error;
          },
        },
        {
          type: "checkbox",
          name: "environments",
          message: "Environments:",
          choices: envChoices,
          validate: (input: readonly string[]) =>
            input.length > 0 || "Select at least one environment",
        },
        {
          type: "confirm",
          name: "isSensitive",
          message: "Is this value sensitive?",
          default: true,
        },
      ]);

      console.log();
      console.log(
        formatRequestSummary({
          key: answers.key.trim(),
          projectName: target.projectName,
          organizationName: target.organizationName,
          environments: answers.environments,
          isSensitive: answers.isSensitive,
        })
      );
      console.log();

      const { submit } = await ask(SCRIPTED)<{ submit: boolean }>([
        {
          type: "confirm",
          name: "submit",
          message: "Submit this request?",
          default: true,
        },
      ]);

      if (!submit) {
        info("Request canceled.");
        return;
      }

      const body = buildCreateVariableRequestBody({
        projectId: target.projectId,
        key: answers.key,
        value: answers.value,
        description: answers.description,
        environments: answers.environments,
        isSensitive: answers.isSensitive,
      });

      const created = await api.createVariableRequest(body);

      success(
        formatRequestSuccessMessage({
          key: created.key,
          projectName: target.projectName,
          organizationName: target.organizationName,
        })
      );
      info(`Status: ${created.status} · Id: ${created._id}`);
    } catch (err) {
      await handleError(err);
    }
  });

function resolveDefaultEntry(projectOption?: string): ProjectEntry | null {
  const configV2 = readProjectConfigV2();
  if (!configV2) {
    if (projectOption) throw notInitialized();
    return null;
  }

  const project = resolveProject(configV2, projectOption);
  if (!project) {
    if (projectOption) {
      throw unknownProject(configV2, projectOption);
    }
    return null;
  }

  return project;
}

function printBanner(email: string, target: RequestTarget): void {
  console.log();
  console.log(
    chalk.dim(
      formatRequestContextBanner({
        email,
        projectName: target.projectName,
        organizationName: target.organizationName,
      })
    )
  );
  console.log();
}

async function resolveEntryNames(
  api: APIClient,
  entry: ProjectEntry
): Promise<{ projectName: string; organizationName: string }> {
  let projectName = entry.projectName;
  let organizationName = entry.organizationName;

  if (!projectName) {
    try {
      const project = await api.getProject(entry.projectId);
      projectName = project.name;
    } catch {}
  }

  if (!organizationName) {
    try {
      const orgs = await api.listOrganizations();
      organizationName =
        orgs.find((o) => o._id === entry.organizationId)?.name ?? "";
    } catch {}
  }

  return {
    projectName: projectName || entry.projectId,
    organizationName: organizationName || entry.organizationId,
  };
}

async function fetchProjectMeta(
  api: APIClient,
  entry: ProjectEntry
): Promise<CliVariablesMeta | undefined> {
  const response = await api.listVariables(
    entry.projectId,
    undefined,
    entry.organizationId
  );
  return response.meta;
}

async function pickRequestTarget(
  api: APIClient
): Promise<RequestTarget | null> {
  const targets = await withSpinner(
    "Finding projects you can request for...",
    async () => {
      const orgs = await api.listOrganizations();
      const orgNameById = Object.fromEntries(orgs.map((o) => [o._id, o.name]));
      const perOrg = await Promise.all(
        orgs.map((org) => api.listProjects(org._id))
      );
      return perOrg.flatMap((projects) =>
        buildEligibleRequestTargets(projects, orgNameById)
      );
    }
  );

  if (targets.length === 0) return null;

  const { projectId } = await ask(SCRIPTED)<{ projectId: string }>([
    {
      type: "list",
      name: "projectId",
      message: "Select a project to request for:",
      choices: buildProjectChoices(targets),
    },
  ]);

  return targets.find((t) => t.projectId === projectId) ?? null;
}
