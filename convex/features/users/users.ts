import { v, ConvexError } from "convex/values";
import { api, internal } from "../../_generated/api";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import { getAuthedUser, requireAuthedUser } from "../../lib/identity";
import { assertOrgAction } from "../../lib/authz";

/**
 * User Queries and Mutations
 */

/** The signed-in caller's own row, or null before their first sync. */
export const me = query({
  args: {},
  handler: async (ctx) => getAuthedUser(ctx),
});

/**
 * Superseded by `me`. Kept for one release: web servers and open tabs from
 * before it still call this, some without a session. A signed-in caller can
 * only ask about themselves, and without a session nothing personal comes
 * back: just what those servers need to let someone in or turn them away.
 */
export const getByWorkosId = query({
  args: { workosId: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity && identity.subject !== args.workosId) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("by_workos_id", (q) => q.eq("workosId", args.workosId))
      .first();
    if (!user || identity) return user;
    return {
      _id: user._id,
      workosId: user.workosId,
      isBanned: user.isBanned,
      banReason: user.banReason,
    };
  },
});

/** Internal twin for Convex-side callers, which already hold a ctx. */
export const _getByWorkosId = internalQuery({
  args: { workosId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("users")
      .withIndex("by_workos_id", (q) => q.eq("workosId", args.workosId))
      .first();
  },
});

export const listAllForLoopsBackfill = internalQuery({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").collect();
    return users.map((u) => ({
      email: u.email,
      name: u.name,
      id: u._id,
    }));
  },
});

/**
 * Create or refresh the caller's row from WorkOS. The id comes from the
 * verified session and the profile from the WorkOS API, never from the
 * caller: admin access and invitations are both decided by this email.
 */
export const syncFromWorkos = action({
  args: {},
  handler: async (ctx): Promise<Doc<"users"> | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new ConvexError(
        "Unauthenticated: no verified user identity on request"
      );
    }
    const profile = await fetchWorkosUser(identity.subject);
    await ctx.runMutation(internal.features.users.users._upsert, {
      workosId: identity.subject,
      email: profile.email,
      name:
        [profile.first_name, profile.last_name].filter(Boolean).join(" ") ||
        undefined,
      avatarUrl: profile.profile_picture_url || undefined,
    });
    return ctx.runQuery(api.features.users.users.me, {});
  },
});

type WorkosUser = {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  profile_picture_url?: string | null;
};

async function fetchWorkosUser(workosId: string): Promise<WorkosUser> {
  const apiKey = process.env.WORKOS_API_KEY;
  if (!apiKey) throw new Error("WORKOS_API_KEY is not set in Convex");
  const response = await fetch(
    `https://api.workos.com/user_management/users/${encodeURIComponent(workosId)}`,
    { headers: { Authorization: `Bearer ${apiKey}` } }
  );
  if (!response.ok) {
    throw new Error(`WorkOS user lookup failed (${response.status})`);
  }
  const user = (await response.json()) as Partial<WorkosUser>;
  if (!user.email) throw new Error("WorkOS user has no email");
  return { ...user, email: user.email };
}

/** Internal: a public caller could put any email on any row. */
export const _upsert = internalMutation({
  args: {
    workosId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    const existingUser = await ctx.db
      .query("users")
      .withIndex("by_workos_id", (q) => q.eq("workosId", args.workosId))
      .first();

    if (existingUser) {
      if (existingUser.isBanned) {
        throw new Error(
          "Your account has been suspended." +
            (existingUser.banReason
              ? ` Reason: ${existingUser.banReason}`
              : " Please contact support for more information.")
        );
      }

      await ctx.db.patch(existingUser._id, {
        email: args.email,
        name: args.name,
        avatarUrl: args.avatarUrl,
        lastActiveAt: now,
      });
      return existingUser._id;
    }

    const userId = await ctx.db.insert("users", {
      workosId: args.workosId,
      email: args.email,
      name: args.name,
      avatarUrl: args.avatarUrl,
      createdAt: now,
      lastActiveAt: now,
    });

    await ctx.scheduler.runAfter(
      0,
      internal.features.emails.emails.sendWelcomeEmail,
      {
        to: args.email,
        name: args.name,
      }
    );

    await ctx.scheduler.runAfter(
      0,
      internal.features.emails.loops.syncContactToLoops,
      {
        email: args.email,
        name: args.name,
        userId: userId,
      }
    );

    return userId;
  },
});

export const updateProfile = mutation({
  args: {
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Self-service only: the acting user is derived from the verified identity,
    // so a caller can only ever update their own profile.
    const actor = await requireAuthedUser(ctx);

    const updateData: Record<string, unknown> = {};
    if (args.name !== undefined) updateData.name = args.name;
    if (args.avatarUrl !== undefined) updateData.avatarUrl = args.avatarUrl;

    await ctx.db.patch(actor._id, updateData);

    return actor._id;
  },
});

export const getOwnSessions = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireAuthedUser(ctx);

    // Since the device-flow cutover, cliTokens is the device-session record for
    // BOTH the CLI and the extension — split by clientType. Legacy rows with no
    // clientType are treated as CLI.
    const deviceSessions = await ctx.db
      .query("cliTokens")
      .withIndex("by_user_active", (q) =>
        q.eq("userId", actor._id).eq("isActive", true)
      )
      .collect();

    return {
      cli: deviceSessions
        .filter((t) => t.clientType !== "extension")
        .map((t) => ({
          id: t._id,
          type: "cli" as const,
          deviceName: t.deviceName ?? "CLI",
          lastUsedAt: t.lastUsedAt,
          createdAt: t.createdAt,
          expiresAt: t.expiresAt,
        })),
      extension: deviceSessions
        .filter((t) => t.clientType === "extension")
        .map((t) => ({
          id: t._id,
          type: "extension" as const,
          deviceName: t.deviceName ?? "VS Code Extension",
          lastUsedAt: t.lastUsedAt,
          createdAt: t.createdAt,
          expiresAt: t.expiresAt,
        })),
    };
  },
});

export const revokeOwnSessions = mutation({
  args: {},
  handler: async (ctx) => {
    // Self-service only: revokes the acting user's own sessions.
    const actor = await requireAuthedUser(ctx);
    const now = Date.now();
    let count = 0;
    // WorkOS session ids to revoke server-side (in the calling Next.js route,
    // which holds the WorkOS SDK) so remote sign-out is real.
    const sessionIds: string[] = [];

    const deviceSessions = await ctx.db
      .query("cliTokens")
      .withIndex("by_user_active", (q) =>
        q.eq("userId", actor._id).eq("isActive", true)
      )
      .collect();

    for (const token of deviceSessions) {
      await ctx.db.patch(token._id, { isActive: false, revokedAt: now });
      if (token.sessionId) sessionIds.push(token.sessionId);
      count++;
    }

    // Also tear down any active project-access (extension link) scoping records
    // so "sign out everywhere" fully de-scopes linked devices.
    const projectLinks = await ctx.db
      .query("projectAccess")
      .withIndex("by_user", (q) => q.eq("userId", actor._id))
      .collect()
      .then((rows) => rows.filter((doc) => doc.isActive === true));

    for (const link of projectLinks) {
      await ctx.db.patch(link._id, { isActive: false });
      count++;
    }

    return { revoked: count, sessionIds };
  },
});

/**
 * Search an organization's members for the invite picker, annotated with
 * whether each result is already a member or already invited.
 *
 * Replaces GET /api/users/search, which composed this from three separate
 * queries and — because it reached `users.search` through the UNAUTHENTICATED
 * Convex client — left that query ungated. Anyone who knew an organization id
 * could enumerate its members. Authorization is required here, once, before
 * anything is read.
 */
export const searchForInvite = query({
  args: {
    searchTerm: v.string(),
    organizationId: v.id("organizations"),
    limit: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      _id: v.id("users"),
      email: v.string(),
      name: v.optional(v.string()),
      avatarUrl: v.optional(v.string()),
      isMember: v.boolean(),
      hasPendingInvitation: v.boolean(),
    })
  ),
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    // Inviting is the reason to search, so the gate is the invite capability.
    await assertOrgAction(
      ctx,
      actor._id,
      args.organizationId,
      "org:invite_member"
    );

    const searchLower = args.searchTerm.toLowerCase();
    const limit = args.limit ?? 10;

    const members = await ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .collect();
    const memberIds = new Set(members.map((m) => m.userId));

    const invitations = await ctx.db
      .query("invitations")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .collect();
    const now = Date.now();
    const pendingEmails = new Set(
      invitations
        .filter((i) => i.status === "pending" && i.expiresAt > now)
        .map((i) => i.email.toLowerCase())
    );

    const users = await Promise.all(members.map((m) => ctx.db.get(m.userId)));

    return users
      .filter(
        (user): user is NonNullable<typeof user> =>
          user !== null &&
          (user.email.toLowerCase().includes(searchLower) ||
            (user.name?.toLowerCase().includes(searchLower) ?? false))
      )
      .slice(0, limit)
      .map((user) => ({
        _id: user._id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl,
        isMember: memberIds.has(user._id),
        hasPendingInvitation: pendingEmails.has(user.email.toLowerCase()),
      }));
  },
});
