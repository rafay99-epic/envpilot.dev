import type { CapabilityKey } from "@convex/lib/capabilities";

/**
 * Which capabilities make each MCP tool worth showing. Holding any one of
 * them shows the tool; "everyone" is for tools with nothing to gate.
 *
 * Keyed by capability, never by role, so a role made in the admin panel gets
 * the right tools without a change here. This only shapes the list. The
 * Convex action behind each tool decides what a call may do.
 */

// A role whose access comes from per-item grants can hold write access to
// single variables, files or accounts, the ones it created included.
const GRANTS = "access.grant_fallback";

const CAN_FILE_REQUESTS: readonly CapabilityKey[] = [
  "project.variables.create",
  "project.variables.update",
  "project.variables.delete",
  "project.files.create",
  "project.files.update",
  "project.files.delete",
  "project.accounts.create",
  "project.accounts.update",
  "project.accounts.delete",
];

const CAN_RESTORE: readonly CapabilityKey[] = [
  "project.variables.delete",
  "project.files.delete",
  "project.accounts.delete",
  "project.docs.delete",
  // Your own drafts follow the right to write pages.
  "project.docs.create",
];

export const TOOL_ACCESS = {
  envpilot_list_organizations: "everyone",
  envpilot_list_projects: "everyone",
  envpilot_search: "everyone",
  envpilot_get_variables: "everyone",
  envpilot_get_variable: "everyone",
  envpilot_list_files: "everyone",
  envpilot_get_file: "everyone",
  envpilot_list_accounts: "everyone",
  envpilot_get_account: "everyone",
  envpilot_search_docs: "everyone",
  envpilot_get_doc: "everyone",

  envpilot_create_project: ["org.projects.create"],
  envpilot_update_project: ["project.update"],

  envpilot_create_variable: ["project.variables.create"],
  envpilot_set_variables: [
    "project.variables.create",
    "project.variables.update",
    GRANTS,
  ],
  envpilot_update_variable: ["project.variables.update", GRANTS],
  envpilot_delete_variables: ["project.variables.delete"],

  envpilot_upload_file: [
    "project.files.create",
    "project.files.update",
    GRANTS,
  ],
  envpilot_update_file: ["project.files.update", GRANTS],
  envpilot_delete_file: ["project.files.delete"],

  envpilot_create_account: ["project.accounts.create"],
  envpilot_update_account: ["project.accounts.update", GRANTS],
  envpilot_delete_account: ["project.accounts.delete"],

  envpilot_create_doc: ["project.docs.create"],
  envpilot_list_doc_drafts: ["project.docs.create"],
  envpilot_update_doc_draft: ["project.docs.create"],
  envpilot_publish_doc: ["project.docs.publish"],
  envpilot_unpublish_doc: ["project.docs.publish"],
  envpilot_delete_doc: ["project.docs.delete", "project.docs.create"],

  envpilot_list_trash: CAN_RESTORE,
  envpilot_restore: CAN_RESTORE,

  envpilot_list_requests: [...CAN_FILE_REQUESTS, GRANTS],
  envpilot_cancel_request: [...CAN_FILE_REQUESTS, GRANTS],
} as const satisfies Record<string, "everyone" | readonly CapabilityKey[]>;

export type McpToolName = keyof typeof TOOL_ACCESS;

/** The tools a person holding these capabilities sees. */
export function toolsFor(
  capabilities: Iterable<string>
): ReadonlySet<McpToolName> {
  const held = new Set(capabilities);
  const names = Object.keys(TOOL_ACCESS) as McpToolName[];
  return new Set(
    names.filter((name) => {
      const needs: "everyone" | readonly CapabilityKey[] = TOOL_ACCESS[name];
      return needs === "everyone" || needs.some((key) => held.has(key));
    })
  );
}
