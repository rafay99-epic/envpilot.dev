import { ConvexError, v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  requireAccountAccess,
  authorizeAccountAccess,
} from "../../lib/authHelpers";
import { PURGE_RETENTION_DAYS } from "../vault/gc";
import { getAuthedUser, requireAuthedUser } from "../../lib/identity";
import {
  isEnvironmentScopeAllowed,
  normalizeOrgRole,
  getActiveMembership,
  getRoleProfile,
  bypassesAssignment,
  hasCapability,
  effectiveEnvironments,
  profileToLegacyProjectRole,
} from "../../lib/authz";

/**
 * Shared Account Queries
 *
 * A project account is a service-login credential (username/email + password +
 * website) whose secret payload lives encrypted in WorkOS Vault. Convex stores
 * only the vault reference plus non-secret metadata. RBAC, environment scoping,
 * and per-account viewer sharing mirror environmentVariables exactly — see
 * authz.getAccountAccess / authHelpers.requireAccountAccess.
 */

/**
 * Build an accountId → active grant lookup from a caller's grant rows.
 *
 * Mirror of variables.buildActiveGrantMap: only rows that are active and
 * unexpired qualify, and the first such row per account wins. Callers pass
 * rows already filtered to isActive=true (via the by_user_active index).
 */
function buildActiveAccountGrantMap(
  grants: Doc<"accountPermissions">[]
): Map<string, Doc<"accountPermissions">> {
  const now = Date.now();
  const byAccount = new Map<string, Doc<"accountPermissions">>();
  for (const grant of grants) {
    if (!grant.isActive) continue;
    if (grant.expiresAt && grant.expiresAt <= now) continue;
    const key = grant.accountId as string;
    if (!byAccount.has(key)) byAccount.set(key, grant);
  }
  return byAccount;
}

// ==========================================
// QUERIES
// ==========================================

/**
 * List accounts with unified-role and per-account access information.
 *
 * Access rules (unified model — see convex/authz.ts):
 * - Owners: write access to every account
 * - Project managers / team leads assigned to the project: write access
 * - Developers assigned to the project: value access via per-account grants;
 *   they still see metadata (no vault refs) for ungranted accounts
 * - Unassigned org members: read-only on accounts explicitly shared with them
 *   via an active grant (per-account viewer sharing)
 *
 * vaultRef is spread onto a row ONLY when hasAccess is true.
 */
export const listWithAccess = query({
  args: {
    projectId: v.id("projects"),
    limit: v.optional(v.number()),
  },
  // Identity comes from the verified JWT — never a client-supplied userId
  // (that let any caller compute another member's access, vaultRefs
  // included, and would have made the suspension guard here spoofable).
  handler: async (ctx, args) =>
    listAccountsFor(ctx, (await requireAuthedUser(ctx))._id, args),
});

/** `listWithAccess` for an already-verified user; the MCP server's entry point. */
export async function listAccountsFor(
  ctx: QueryCtx,
  userId: Id<"users">,
  args: { projectId: Id<"projects">; limit?: number }
) {
  const project = await ctx.db.get(args.projectId);
  if (!project || project.deletedAt) {
    return [];
  }

  // Get user's org membership to determine their unified role. A suspended
  // member is treated as a non-member here (no vaultRefs surface).
  const membership = await getActiveMembership(
    ctx,
    project.organizationId,
    userId
  );

  if (!membership) {
    return [];
  }

  const orgRole = normalizeOrgRole(membership.role);
  const profile = await getRoleProfile(ctx, orgRole);
  const isOwner = bypassesAssignment(profile);

  // Assignment is a pure scope check — projectMembers.role is legacy
  // and never consulted for authorization.
  let assigned = false;
  let environmentScope: string[] | undefined;
  if (!isOwner) {
    const projectMembership = await ctx.db
      .query("projectMembers")
      .withIndex("by_project_and_user", (q) =>
        q.eq("projectId", args.projectId).eq("userId", userId)
      )
      .first();
    assigned = !!projectMembership;
    // Role default narrowed by the assignment; undefined for non-scoped roles.
    environmentScope = effectiveEnvironments(
      profile,
      projectMembership?.environments
    );
  }

  // The owner class and assigned blanket-write roles have write access
  const roleAccess =
    isOwner || (assigned && hasCapability(profile, "project.accounts.update"));
  const roleRead = assigned && hasCapability(profile, "access.blanket_read");
  const canManagePermissions =
    isOwner ||
    (assigned && hasCapability(profile, "project.permissions.manage"));
  const projectRole = profileToLegacyProjectRole(profile, assigned);

  const allAccounts = await ctx.db
    .query("projectAccounts")
    .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
    .take(args.limit ?? 500);
  // Scoped developers never receive out-of-scope accounts at all —
  // not even their metadata
  const accounts = allAccounts.filter(
    (account) =>
      account.deletedAt === undefined &&
      isEnvironmentScopeAllowed(environmentScope, account.environments)
  );

  // Prefetch the caller's active grants ONCE instead of one indexed query
  // per account (getActiveAccountGrant N+1).
  const grantByAccount = buildActiveAccountGrantMap(
    await ctx.db
      .query("accountPermissions")
      .withIndex("by_user_active", (q) =>
        q.eq("userId", userId).eq("isActive", true)
      )
      .collect()
  );

  const accountsWithAccess = accounts.map((account) => {
    const grant = grantByAccount.get(account._id as string) ?? null;

    // Mirrors getAccountAccess: owner class → write; assigned blanket-write
    // roles → write; auditor class → read; grant fallback per grant;
    // unassigned grant holders capped at read.
    let access: "write" | "read" | null = null;
    if (roleAccess) {
      access = "write";
    } else if (roleRead) {
      access = "read";
    } else if (grant) {
      access =
        !assigned || grant.permission === "read"
          ? "read"
          : hasCapability(profile, "access.grant_fallback")
            ? "write"
            : "read";
    }

    const hasAccess = access !== null;
    const effectivePermission = canManagePermissions ? "admin" : access;

    // Vault refs are only returned for accounts the user can access;
    // assigned members still see metadata for the rest.
    const { vaultRef, ...metadata } = account;

    return {
      ...metadata,
      ...(hasAccess ? { vaultRef } : {}),
      hasAccess,
      permission: effectivePermission,
      roleAccess,
      userRole: orgRole,
      projectRole,
      canManagePermissions,
    };
  });

  // Assigned members (and owners) may list metadata for every account;
  // grant-only viewers see just the accounts shared with them.
  if (!isOwner && !assigned) {
    return accountsWithAccess.filter((a) => a.hasAccess);
  }

  return accountsWithAccess;
}

/**
 * Fetch a single account for a caller with at least read access.
 * Throws if the account is missing/deleted or the caller has no access.
 * The returned row includes vaultRef so the reveal API route can read Vault.
 */
export const get = internalQuery({
  args: {
    accountId: v.id("projectAccounts"),
    userId: v.id("users"),
    // Minimum access the caller must hold. Defaults to "read". Callers that
    // are about to mutate the underlying Vault secret (credential rotation)
    // pass "write" so the request is rejected BEFORE any Vault write happens.
    minimumAccess: v.optional(v.union(v.literal("read"), v.literal("write"))),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.accountId);
    if (!account || account.deletedAt) {
      throw new ConvexError("Account not found");
    }

    // Authorization: owner / assigned PM/TL / developer or viewer with a grant
    await requireAccountAccess(
      ctx,
      args.userId,
      account,
      args.minimumAccess ?? "read"
    );

    return account;
  },
});

/**
 * List a project's soft-deleted accounts that are still within the
 * PURGE_RETENTION_DAYS restore window — twin of variables.getDeleted.
 * vaultGc purges anything older, so those are excluded here rather than
 * surfaced as "restorable".
 *
 * Authorization mirrors restore: only owners / assigned PM / team lead
 * ("project:delete_account") may see the trash list. Like the other
 * list-style queries in this file (listWithAccess) this returns [] rather
 * than throwing when the project is gone or the caller lacks access, so the
 * UI can render nothing instead of erroring.
 */
export const getDeleted = query({
  args: {
    projectId: v.id("projects"),
    /** Ignored: the caller comes from the session. Older clients send it. */
    userId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const caller = await getAuthedUser(ctx);
    return caller ? deletedAccountsFor(ctx, caller._id, args) : [];
  },
});

/** One project's trashed accounts this person may restore, newest first. */
export async function deletedAccountsFor(
  ctx: QueryCtx,
  userId: Id<"users">,
  args: { projectId: Id<"projects"> }
) {
  const project = await ctx.db.get(args.projectId);
  if (!project || project.deletedAt) {
    return [];
  }

  let environmentScope: string[] | undefined;
  try {
    ({ environmentScope } = await authorizeAccountAccess(ctx, {
      userId: userId,
      projectId: args.projectId,
      action: "project:delete_account",
      preloadedProject: project,
    }));
  } catch {
    return [];
  }

  const cutoff = Date.now() - PURGE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  // by_project_deleted reads exactly this project's soft-deleted rows in
  // the restore window — see variables.getDeleted for the ordering note.
  // desc: newest deletions first so the 100-row cap drops the oldest.
  const deletedAccounts = await ctx.db
    .query("projectAccounts")
    .withIndex("by_project_deleted", (q) =>
      q.eq("projectId", args.projectId).gte("deletedAt", cutoff)
    )
    .order("desc")
    .take(100);

  return deletedAccounts
    .filter((account) =>
      isEnvironmentScopeAllowed(environmentScope, account.environments)
    )
    .map((account) => ({
      _id: account._id,
      name: account.name,
      environments: account.environments,
      deletedAt: account.deletedAt as number,
    }));
}
