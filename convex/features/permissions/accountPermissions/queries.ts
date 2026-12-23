import { v } from "convex/values";
import { query, type QueryCtx } from "../../../_generated/server";
import type { Doc, Id } from "../../../_generated/dataModel";
import { getAuthedUser } from "../../../lib/identity";
import { batchGetUsers, userInfo } from "../../../lib/users";
import {
  assertProjectAction,
  filterMembersStrictlyBelow,
  normalizeOrgRole,
  type OrgRole,
} from "../../../lib/authz";

/**
 * Per-account permission grants — the shared-account analog of
 * convex/permissions.ts (variablePermissions). Same authorization contract:
 * ALL mutations funnel through
 * assertProjectAction(ctx, actor, projectId, "project:manage_account_permissions")
 * — owners bypass assignment; project managers and team leads must be assigned
 * to the account's project; developers can never manage grants.
 */

/** Whether the user may manage grants on an account, as the mutations decide. */
async function canManageGrants(
  ctx: QueryCtx,
  account: Doc<"projectAccounts">,
  userId: Id<"users">
): Promise<boolean> {
  return assertProjectAction(
    ctx,
    userId,
    account.projectId,
    "project:manage_account_permissions"
  ).then(
    () => true,
    () => false
  );
}

// Full accountPermissions doc shape, for `returns` validators that spread docs
const permissionDocFields = {
  _id: v.id("accountPermissions"),
  _creationTime: v.number(),
  accountId: v.id("projectAccounts"),
  userId: v.id("users"),
  permission: v.union(v.literal("read"), v.literal("write")),
  grantedBy: v.id("users"),
  grantedAt: v.number(),
  expiresAt: v.optional(v.number()),
  isActive: v.boolean(),
  revokedAt: v.optional(v.number()),
  revokedBy: v.optional(v.id("users")),
};

const userInfoValidator = v.union(
  v.object({
    _id: v.id("users"),
    name: v.optional(v.string()),
    email: v.string(),
  }),
  v.null()
);

// Registry-driven role slugs — open string set (see lib/roleCompat.ts).
const orgRoleValidator = v.string();

// ==========================================
// QUERIES
// ==========================================

export const getForAccount = query({
  args: { accountId: v.id("projectAccounts") },
  returns: v.array(
    v.object({
      ...permissionDocFields,
      user: userInfoValidator,
      grantedByUser: v.union(
        v.object({ name: v.optional(v.string()), email: v.string() }),
        v.null()
      ),
      revokedByUser: v.union(
        v.object({ name: v.optional(v.string()), email: v.string() }),
        v.null()
      ),
    })
  ),
  handler: async (ctx, args) => {
    // Grants carry other members' emails: only for people who manage them.
    const caller = await getAuthedUser(ctx);
    const account = await ctx.db.get(args.accountId);
    if (!caller || !account || account.deletedAt) return [];
    if (!(await canManageGrants(ctx, account, caller._id))) return [];

    const permissions = await ctx.db
      .query("accountPermissions")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .collect();

    const allUserIds = permissions.flatMap((p) => [
      p.userId,
      p.grantedBy,
      p.revokedBy,
    ]);
    const userMap = await batchGetUsers(ctx, allUserIds);

    return permissions.map((perm) => {
      const user = userMap.get(perm.userId.toString());
      const grantedBy = userMap.get(perm.grantedBy.toString());
      const revokedBy = perm.revokedBy
        ? userMap.get(perm.revokedBy.toString())
        : undefined;
      return {
        ...perm,
        user: userInfo(user),
        grantedByUser: grantedBy
          ? { name: grantedBy.name, email: grantedBy.email }
          : null,
        revokedByUser: revokedBy
          ? { name: revokedBy.name, email: revokedBy.email }
          : null,
      };
    });
  },
});

/**
 * Get org members who can be granted a permission on an account.
 *
 * Eligibility mirrors the mutation target rule exactly: the member must be
 * strictly below the requester's role level (owners can grant to anyone),
 * must not be the requester, and must not already hold an active grant on the
 * account. Members do NOT need a project assignment — unassigned members
 * receive read-only "viewer" access via their grant.
 */
export const getAssignableMembers = query({
  args: {
    accountId: v.id("projectAccounts"),
    /** Ignored: the caller comes from the session. Older clients send it. */
    requestingUserId: v.optional(v.id("users")),
  },
  returns: v.array(
    v.object({
      _id: v.id("users"),
      email: v.string(),
      name: v.optional(v.string()),
      avatarUrl: v.optional(v.string()),
      role: orgRoleValidator,
      isAssignedToProject: v.boolean(),
    })
  ),
  handler: async (ctx, args) => {
    const caller = await getAuthedUser(ctx);
    if (!caller) return [];

    const account = await ctx.db.get(args.accountId);
    if (!account || account.deletedAt) {
      return [];
    }

    const project = await ctx.db.get(account.projectId);
    if (!project || project.deletedAt) {
      return [];
    }

    // Requester must be able to manage permissions on this account
    let requesterRole: OrgRole;
    try {
      const auth = await assertProjectAction(
        ctx,
        caller._id,
        account.projectId,
        "project:manage_account_permissions"
      );
      requesterRole = auth.orgRole;
    } catch (err) {
      console.error("accountPermissions.getAssignableMembers.denied", {
        accountId: args.accountId,
        requestingUserId: caller._id,
        projectId: account.projectId,
        error: String(err),
      });
      return [];
    }

    // All org members are candidates — grants can target users who are not
    // assigned to the project (per-account viewer sharing)
    const orgMembers = await ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", project.organizationId)
      )
      .collect();

    // Existing active grants for this account
    const existingPermissions = (
      await ctx.db
        .query("accountPermissions")
        .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
        .collect()
    ).filter((p) => p.isActive);

    const usersWithPermissions = new Set(
      existingPermissions.map((p) => p.userId.toString())
    );

    // Project assignments, so the UI can distinguish assigned members from
    // grant-only viewers
    const projectMembers = await ctx.db
      .query("projectMembers")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    const assignedUserIds = new Set(
      projectMembers.map((pm) => pm.userId.toString())
    );

    // Owner-class grants to anyone; everyone else only strictly below their
    // registry-resolved level (custom roles rank correctly).
    const eligibleMembers = await filterMembersStrictlyBelow(
      ctx,
      requesterRole,
      orgMembers.filter((member) => {
        if (member.userId === caller._id) return false;
        if (usersWithPermissions.has(member.userId.toString())) return false;
        return true;
      })
    );

    // Batch fetch every eligible user in one pass instead of one ctx.db.get
    // per member (getAssignableMembers N+1).
    const userMap = await batchGetUsers(
      ctx,
      eligibleMembers.map((member) => member.userId)
    );

    const assignableMembers = eligibleMembers.map((member) => {
      const user = userMap.get(member.userId.toString());
      return user
        ? {
            _id: user._id,
            email: user.email,
            name: user.name,
            avatarUrl: user.avatarUrl,
            role: normalizeOrgRole(member.role),
            isAssignedToProject: assignedUserIds.has(member.userId.toString()),
          }
        : null;
    });

    return assignableMembers.filter((member) => member !== null);
  },
});
