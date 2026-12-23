import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";

/** A row of the page that lists every variable of the organization. */
export type OrgVariable = FunctionReturnType<
  typeof api.features.variables.queries.listOrgVariablesWithAccessPaginated
>["page"][number];

export type OrgSharingFilter = "all" | "shared" | "single";

export interface OrgVariableFilters {
  search: string;
  projectId: string;
  environment: string;
  tagIds: readonly string[];
  sharing: OrgSharingFilter;
}

/** Whether a project reads this row: its own, or shared with it. */
export function isUsedIn(
  row: Pick<OrgVariable, "projectId" | "shared">,
  projectId: string
): boolean {
  return row.shared
    ? row.shared.projects.some((project) => project._id === projectId)
    : row.projectId === projectId;
}

function matches(
  row: OrgVariable,
  filters: OrgVariableFilters,
  tagNames: ReadonlyMap<string, string>
): boolean {
  if (filters.sharing === "shared" && !row.shared) return false;
  if (filters.sharing === "single" && row.shared) return false;
  if (filters.projectId !== "all" && !isUsedIn(row, filters.projectId)) {
    return false;
  }
  if (
    filters.environment !== "all" &&
    !row.environments.includes(filters.environment)
  ) {
    return false;
  }
  if (
    filters.tagIds.length > 0 &&
    !row.tagIds?.some((id) => filters.tagIds.includes(id))
  ) {
    return false;
  }
  const needle = filters.search.trim().toLowerCase();
  if (needle === "") return true;
  const searched = [
    row.key,
    row.description,
    ...(row.shared ? [] : [row.projectName]),
    ...(row.shared?.projects.map((project) => project.name) ?? []),
    ...(row.tagIds ?? []).map((id) => tagNames.get(id)),
  ];
  return searched.some((text) => text?.toLowerCase().includes(needle));
}

/** Rows that pass the filters, by key, then shared first, then by project. */
export function listOrgVariables(
  rows: readonly OrgVariable[],
  filters: OrgVariableFilters,
  tagNames: ReadonlyMap<string, string>
): OrgVariable[] {
  return rows
    .filter((row) => matches(row, filters, tagNames))
    .sort(
      (a, b) =>
        a.key.localeCompare(b.key) ||
        Number(!a.shared) - Number(!b.shared) ||
        a.projectName.localeCompare(b.projectName)
    );
}

/**
 * What the caller may do with a row, by the server's rules. A write grant is
 * enough to edit one project's variable, never a shared one: that takes the
 * role's own right, in every project it reaches (`permission` is "write").
 */
export function rowRights(
  row: Pick<OrgVariable, "permission" | "shared">,
  role: { canUpdate: boolean; canDelete: boolean }
): { canEdit: boolean; canDelete: boolean } {
  const hasWrite = row.permission === "write";
  return row.shared
    ? {
        canEdit: role.canUpdate && hasWrite,
        canDelete: role.canDelete && hasWrite,
      }
    : { canEdit: role.canUpdate || hasWrite, canDelete: role.canDelete };
}

/**
 * For each shared row, the projects it reaches that use their own value
 * instead, in the environment filtered on or else in at least one.
 */
export function projectsWithOwnValue(
  rows: readonly OrgVariable[],
  environment = "all"
): Map<Id<"environmentVariables">, string[]> {
  const ownByKey = new Map<string, OrgVariable[]>();
  for (const row of rows) {
    if (!row.shared) {
      ownByKey.set(row.key, [...(ownByKey.get(row.key) ?? []), row]);
    }
  }
  const result = new Map<Id<"environmentVariables">, string[]>();
  for (const row of rows) {
    if (!row.shared) continue;
    const names = (ownByKey.get(row.key) ?? [])
      .filter(
        (own) =>
          isUsedIn(row, own.projectId) &&
          own.environments.some(
            (env) =>
              row.environments.includes(env) &&
              (environment === "all" || env === environment)
          )
      )
      .map((own) => own.projectName);
    if (names.length > 0) result.set(row._id, [...new Set(names)].sort());
  }
  return result;
}

/** Where a revealed value is kept: a changed variable gets a new key. */
export function revealKey(
  variable: Pick<OrgVariable, "_id" | "version">
): string {
  return `${variable._id}:${variable.version}`;
}
