export type OrgRole = string;
export type VariablePermission = "read" | "write";
export type LegacyOrgRole = "admin" | "team_lead" | "member";
export type LegacyProjectRole = "manager" | "developer" | "viewer";

export const ROLE_LEVEL: Record<string, number> = {
  owner: 100,
  project_manager: 80,
  team_lead: 60,
  editor: 50,
  developer: 40,
  viewer: 20,
};

export function normalizeOrgRole(role: string | null | undefined): OrgRole {
  switch (role) {
    case "admin":
      return "owner";
    case "member":
      return "developer";
    case undefined:
    case null:
    case "":
      return "developer";
    default:
      return role;
  }
}

export function roleLevel(role: string | null | undefined): number {
  return ROLE_LEVEL[normalizeOrgRole(role)] ?? 0;
}

export function formatRoleLabel(
  role: string | null | undefined,
  meta?: { displayName?: string | null }
): string {
  if (meta?.displayName) return meta.displayName;
  return normalizeOrgRole(role)
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export interface ProjectAccess {
  role: OrgRole;
  assigned: boolean;
  environmentScope?: string[] | null;
  hasWriteAccess: boolean;
}

export function isFileWritable(access: ProjectAccess): boolean {
  if (access.role === "owner") return true;
  if (!access.assigned) return false;
  switch (access.role) {
    case "project_manager":
    case "team_lead":
      return true;
    default:
      return access.hasWriteAccess;
  }
}
