import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Id } from "@convex/_generated/dataModel";
import {
  docReviewUrl,
  environmentEnum,
  environmentsInput,
  organizationInput,
  projectInput,
  requestsUrl,
  run,
  structured,
  writeAnnotations,
  writeResult,
  writeResultShape,
} from "./tool-kit";

/** Tools that change, remove and bring back what a project already holds. */

const PROTECTED_NOTE =
  "A protected environment is never written directly: the call files a change request (status=proposed) that a second person approves.";

const TRASH_NOTE =
  "Nothing is erased: it stays in the project's trash for 7 days and envpilot_restore brings it back.";

const removeResultShape = {
  status: z.enum(["trashed", "removed_from_environment", "proposed"]),
  remainingEnvironments: z
    .array(z.string())
    .optional()
    .describe("Environments that still have it"),
  stillIn: z
    .array(z.string())
    .optional()
    .describe(
      "Environments where a separate item with the same key or path, holding its own value, still exists"
    ),
  requestId: z.string().optional(),
  protectedEnvironments: z.array(z.string()).optional(),
  reviewUrl: z.string().optional(),
};

/** Adds the approval link to a result that became a change request. */
function withReview<T extends { status: string }>(project: string, result: T) {
  return result.status === "proposed"
    ? { ...result, reviewUrl: requestsUrl(project) }
    : result;
}

const allEnvironmentsInput = z
  .boolean()
  .optional()
  .describe(
    "Move it to the trash in every environment it covers, not only the one named. A separate item with the same key in another environment stays and is listed in stillIn."
  );

const docIdInput = z
  .string()
  .describe("A docId from envpilot_search_docs or envpilot_list_doc_drafts");

const docStateShape = {
  docId: z.string(),
  slug: z.string(),
  status: z.enum(["published", "draft", "trashed"]),
  reviewUrl: z.string().optional(),
};

export function registerManageTools(
  registerTool: McpServer["registerTool"]
): void {
  registerTool(
    "envpilot_update_project",
    {
      title: "Update Project",
      description:
        "Changes a project's name or description. The slug never changes, so links and linked folders keep working.",
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        name: z.string().min(1).max(100).optional().describe("New name"),
        description: z
          .string()
          .max(500)
          .optional()
          .describe("New description; an empty string clears it"),
      },
      outputSchema: {
        name: z.string(),
        slug: z.string(),
        description: z.string().optional(),
      },
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_update_project", extra.authInfo, async (b) =>
        structured(
          await b.updateProject({
            organization: args.organization,
            projectSlug: args.project,
            name: args.name,
            description: args.description,
          })
        )
      )
  );

  registerTool(
    "envpilot_set_variables",
    {
      title: "Set Many Variables",
      description: `Creates or updates up to 200 variables in one environment, the shape of a .env file. Existing keys get the new value, new keys are created, and unchanged ones are left alone. Keys missing from the call are never deleted. A key you cannot write is listed in refused with the reason while the others go ahead. ${PROTECTED_NOTE} For a .env file on disk, the command \`envpilot push\` uploads it without the values passing through this conversation.`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        environment: environmentEnum,
        variables: z
          .array(
            z.object({
              key: z.string(),
              value: z.string(),
              description: z.string().optional(),
              sensitive: z.boolean().optional(),
            })
          )
          .min(1)
          .max(200),
      },
      outputSchema: {
        created: z.array(z.string()),
        updated: z.array(z.string()),
        unchanged: z
          .array(z.string())
          .describe(
            "Already had this value. A key read from a shared variable stays shared, and its description is not changed."
          ),
        proposed: z
          .array(z.object({ key: z.string(), requestId: z.string() }))
          .describe("Waiting for a second person's approval"),
        refused: z.array(z.object({ key: z.string(), reason: z.string() })),
        overridesShared: z
          .array(z.string())
          .describe(
            "Keys that came from a shared variable and now have their own value in this project"
          ),
        reviewUrl: z.string().optional(),
      },
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_set_variables", extra.authInfo, async (b) => {
        const result = await b.setVariables({
          organization: args.organization,
          projectSlug: args.project,
          environment: args.environment,
          variables: args.variables.map(({ sensitive, ...entry }) => ({
            ...entry,
            isSensitive: sensitive,
          })),
        });
        return structured(
          result.proposed.length > 0
            ? { ...result, reviewUrl: requestsUrl(args.project) }
            : result
        );
      })
  );

  registerTool(
    "envpilot_delete_variables",
    {
      title: "Delete Variables",
      description: `Removes one or more variables from an environment. A variable that covers only that environment moves to the trash; one that covers others stays there and only leaves the named environment, unless all_environments is true. ${TRASH_NOTE} Either every key is handled or none is. ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        environment: environmentEnum,
        keys: z.array(z.string()).min(1).max(100).describe("Exact keys"),
        all_environments: allEnvironmentsInput,
      },
      outputSchema: {
        variables: z.array(
          z.object({
            key: z.string(),
            ...removeResultShape,
            sharedValueIn: z
              .array(z.string())
              .optional()
              .describe(
                "Environments where the project now reads this key from a shared variable again"
              ),
          })
        ),
      },
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_delete_variables", extra.authInfo, async (b) => {
        const variables = await b.deleteVariables({
          organization: args.organization,
          projectSlug: args.project,
          environment: args.environment,
          keys: args.keys,
          allEnvironments: args.all_environments,
        });
        return structured({
          variables: variables.map(({ result, ...entry }) => ({
            ...entry,
            ...withReview(args.project, result),
          })),
        });
      })
  );

  registerTool(
    "envpilot_update_file",
    {
      title: "Update Secret File Details",
      description: `Changes a secret file's path, name, permissions, description or environments. Contents stay as they are; envpilot_upload_file with replace=true changes those. ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        path: z.string().describe("Current path, e.g. certs/ca.pem"),
        environment: environmentEnum
          .optional()
          .describe("Picks the file when the path exists in several"),
        new_path: z.string().optional(),
        name: z.string().optional().describe("Display name"),
        mode: z.enum(["0600", "0400"]).optional(),
        description: z.string().optional(),
        new_environments: environmentsInput
          .optional()
          .describe("The full set of environments it covers afterwards"),
      },
      outputSchema: writeResultShape,
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_update_file", extra.authInfo, async (b) =>
        structured(
          writeResult(
            args.project,
            await b.updateFile({
              organization: args.organization,
              projectSlug: args.project,
              path: args.path,
              environment: args.environment,
              newPath: args.new_path,
              name: args.name,
              mode: args.mode,
              description: args.description,
              environments: args.new_environments,
            })
          )
        )
      )
  );

  registerTool(
    "envpilot_delete_file",
    {
      title: "Delete Secret File",
      description: `Moves a secret file to the trash. When the file covers several environments, environment removes it from that one only and all_environments trashes it everywhere. ${TRASH_NOTE} ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        path: z.string().describe("File path, e.g. certs/ca.pem"),
        environment: environmentEnum.optional(),
        all_environments: allEnvironmentsInput,
      },
      outputSchema: removeResultShape,
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_delete_file", extra.authInfo, async (b) =>
        structured(
          withReview(
            args.project,
            await b.deleteFile({
              organization: args.organization,
              projectSlug: args.project,
              path: args.path,
              environment: args.environment,
              allEnvironments: args.all_environments,
            })
          )
        )
      )
  );

  registerTool(
    "envpilot_update_account",
    {
      title: "Update Shared Account",
      description: `Changes a shared account's login, name, website, description or environments. Pass only what changes: a new password alone keeps the stored username. ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        name: z.string().describe("Exact current account name"),
        new_name: z.string().min(1).optional(),
        username: z.string().optional(),
        password: z.string().optional(),
        website_url: z
          .string()
          .optional()
          .describe("Sign-in URL, http(s) only; an empty string clears it"),
        description: z.string().optional(),
        new_environments: environmentsInput
          .optional()
          .describe("The full set of environments it covers afterwards"),
      },
      outputSchema: writeResultShape,
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_update_account", extra.authInfo, async (b) =>
        structured(
          writeResult(
            args.project,
            await b.updateAccount({
              organization: args.organization,
              projectSlug: args.project,
              name: args.name,
              newName: args.new_name,
              username: args.username,
              password: args.password,
              websiteUrl: args.website_url,
              description: args.description,
              environments: args.new_environments,
            })
          )
        )
      )
  );

  registerTool(
    "envpilot_delete_account",
    {
      title: "Delete Shared Account",
      description: `Moves a shared account to the trash, in every environment it covers. ${TRASH_NOTE} ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        name: z.string().describe("Exact account name"),
      },
      outputSchema: removeResultShape,
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_delete_account", extra.authInfo, async (b) =>
        structured(
          withReview(
            args.project,
            await b.deleteAccount({
              organization: args.organization,
              projectSlug: args.project,
              name: args.name,
            })
          )
        )
      )
  );

  const docTools = [
    {
      name: "envpilot_publish_doc",
      action: "publish",
      title: "Publish a Documentation Page",
      description:
        "Publishes a draft you wrote, so everyone in the project and their agents can read it. Drafts by other people are published in the dashboard.",
    },
    {
      name: "envpilot_unpublish_doc",
      action: "unpublish",
      title: "Return a Page to Draft",
      description:
        "Takes a published page back to draft. Teammates stop seeing it and its share links stop working. The author can then edit it with envpilot_update_doc_draft.",
    },
    {
      name: "envpilot_delete_doc",
      action: "delete",
      title: "Delete a Documentation Page",
      description: `Moves a documentation page to the trash: a draft you wrote, or a published page when your role may delete pages. ${TRASH_NOTE} It comes back as a draft.`,
    },
  ] as const;

  for (const tool of docTools) {
    registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: { doc_id: docIdInput },
        outputSchema: docStateShape,
        annotations: writeAnnotations,
      },
      (args, extra) =>
        run(tool.name, extra.authInfo, async (b) => {
          const { projectSlug, ...state } = await b.changeDocState({
            docId: args.doc_id as Id<"docs">,
            action: tool.action,
          });
          return structured(
            state.status === "trashed"
              ? state
              : { ...state, reviewUrl: docReviewUrl(projectSlug, state.slug) }
          );
        })
    );
  }

  registerTool(
    "envpilot_list_trash",
    {
      title: "List Trash",
      description:
        "Lists what is in a project's trash that you may restore: variables, secret files, shared accounts and documentation pages, newest first (at most 200). Names only, never values. Deleted shared variables are restored in the dashboard.",
      inputSchema: { organization: organizationInput, project: projectInput },
      outputSchema: {
        items: z.array(
          z.object({
            type: z.enum(["variable", "file", "account", "doc"]),
            id: z.string(),
            label: z.string(),
            environments: z.array(z.string()),
            deletedAt: z.number(),
            restorableUntil: z
              .number()
              .describe("Erased for good after this time (ms since 1970)"),
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    (args, extra) =>
      run("envpilot_list_trash", extra.authInfo, async (b) =>
        structured({
          items: await b.listTrash({
            organization: args.organization,
            projectSlug: args.project,
          }),
        })
      )
  );

  registerTool(
    "envpilot_restore",
    {
      title: "Restore from Trash",
      description: `Brings back one item from a project's trash. Refused when something with the same key or path has taken its place. Access given to single people is not restored with it. ${PROTECTED_NOTE}`,
      inputSchema: {
        organization: organizationInput,
        project: projectInput,
        type: z.enum(["variable", "file", "account", "doc"]),
        id: z.string().describe("An id from envpilot_list_trash"),
      },
      outputSchema: {
        status: z.enum(["restored", "proposed"]),
        type: z.enum(["variable", "file", "account", "doc"]).optional(),
        label: z.string().optional(),
        requestId: z.string().optional(),
        protectedEnvironments: z.array(z.string()).optional(),
        reviewUrl: z.string().optional(),
      },
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_restore", extra.authInfo, async (b) =>
        structured(
          withReview(
            args.project,
            await b.restore({
              organization: args.organization,
              projectSlug: args.project,
              type: args.type,
              id: args.id,
            })
          )
        )
      )
  );

  registerTool(
    "envpilot_cancel_request",
    {
      title: "Cancel My Change Request",
      description:
        "Withdraws a change request you filed that is still pending. Requests by other people cannot be canceled, approved or rejected here.",
      inputSchema: {
        request_id: z
          .string()
          .describe("A requestId from envpilot_list_requests"),
      },
      outputSchema: { status: z.literal("canceled"), label: z.string() },
      annotations: writeAnnotations,
    },
    (args, extra) =>
      run("envpilot_cancel_request", extra.authInfo, async (b) =>
        structured({
          status: "canceled",
          ...(await b.cancelRequest({ requestId: args.request_id })),
        })
      )
  );
}
