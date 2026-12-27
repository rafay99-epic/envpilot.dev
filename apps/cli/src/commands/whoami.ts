import { Command } from "commander";
import chalk from "chalk";
import { createAPIClient } from "../lib/api.js";
import {
  getApiUrl,
  getActiveOrganizationId,
  getActiveProjectId,
  getUser,
  getUnifiedRole,
  isAuthenticated,
  listAccounts,
} from "../lib/config.js";
import { formatRoleLabel } from "../lib/roles.js";
import {
  readProjectConfigV2,
  getActiveProject,
} from "../lib/project-config.js";
import { handleError, notAuthenticated } from "../lib/errors.js";
import { printJson } from "../lib/json-output.js";
import { header, keyValue, blank } from "../lib/ui.js";

const nameAndId = (
  id: string | undefined,
  item: { name: string } | null | undefined
): string | undefined =>
  id &&
  (item
    ? `${item.name} ${chalk.dim(`(${id})`)}`
    : `${id} ${chalk.dim("(could not be loaded)")}`);

export const whoamiCommand = new Command("whoami")
  .description("Show the current authenticated user and active CLI context")
  .option("--json", "Output as JSON")
  .action(async (options: { json?: boolean }) => {
    try {
      if (!isAuthenticated()) {
        throw notAuthenticated();
      }

      const api = createAPIClient();
      const user = getUser();
      const projectId = getActiveProjectId();
      const organizationId = getActiveOrganizationId();
      // Listing organizations also proves the session still works.
      const [organizations, project] = await Promise.all([
        api.listOrganizations(),
        projectId ? api.getProject(projectId).catch(() => null) : null,
      ]);
      const organization = organizations.find(
        ({ _id }) => _id === organizationId
      );
      const linkedConfig = readProjectConfigV2();
      const activeProject = linkedConfig
        ? getActiveProject(linkedConfig)
        : null;

      if (options.json) {
        return printJson({
          user: {
            id: user?.id ?? null,
            email: user?.email ?? null,
            name: user?.name ?? null,
          },
          apiUrl: getApiUrl(),
          organization: organizationId
            ? {
                id: organizationId,
                name: organization?.name ?? null,
                slug: organization?.slug ?? null,
                role: organization?.unifiedRole ?? null,
              }
            : null,
          project: projectId
            ? {
                id: projectId,
                name: project?.name ?? null,
                slug: project?.slug ?? null,
              }
            : null,
          linkedProject: activeProject,
        });
      }

      header("Current Session");
      blank();
      keyValue([
        ["Email", user?.email],
        ["Name", user?.name],
        ["API URL", getApiUrl()],
        ["Active Organization", nameAndId(organizationId, organization)],
        [
          "Org Role",
          formatRoleLabel(organization?.unifiedRole ?? getUnifiedRole()),
        ],
        ["Active Project", nameAndId(projectId, project)],
        [
          "Linked Project",
          activeProject?.projectName || activeProject?.projectId,
        ],
        ["Environment", activeProject?.environment],
      ]);
      const accounts = listAccounts();
      if (accounts.length > 1) {
        blank();
        console.log(
          chalk.dim(
            `Accounts: ${accounts.length} (use \`envpilot accounts\` to switch)`
          )
        );
      }

      blank();
      console.log(chalk.dim("Session verified against Convex."));
    } catch (err) {
      await handleError(err);
    }
  });
