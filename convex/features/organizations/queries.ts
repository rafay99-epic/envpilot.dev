import { v } from "convex/values";
import { query, internalQuery, type QueryCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { requireAuthedUser } from "../../lib/identity";
import {
  getActiveMembership,
  getCallerMembership,
  getRoleProfile,
  hasCapability,
  isSuspendedMembership,
  normalizeOrgRole,
} from "../../lib/authz";

const organizationForMemberValidator = v.object({
  _id: v.id("organizations"),
  _creationTime: v.number(),
  name: v.string(),
  slug: v.string(),
  description: v.optional(v.string()),
  logoUrl: v.optional(v.string()),
  settings: v.optional(
    v.object({
      teamLeadsCanCreateProjects: v.optional(v.boolean()),
      sharedVariables: v.optional(v.boolean()),
    })
  ),
  workosOrgId: v.optional(v.string()),
  createdBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
  role: v.string(),
});

const organizationMemberValidator = v.object({
  _id: v.id("organizationMembers"),
  organizationId: v.id("organizations"),
  userId: v.id("users"),
  role: v.string(),
  joinedAt: v.number(),
  invitedBy: v.optional(v.id("users")),
  status: v.optional(v.union(v.literal("active"), v.literal("suspended"))),
  suspendedAt: v.optional(v.number()),
  user: v.object({
    _id: v.id("users"),
    email: v.string(),
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
  }),
});

/**
 * Organization Queries and Mutations
 * Handles all organization-related operations
 */

// ==========================================
// QUERIES
// ==========================================

/**
 * Get all organizations for a user
 */
async function listForUserCore(ctx: QueryCtx, userId: Id<"users">) {
  const memberships = await ctx.db
    .query("organizationMembers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

  const organizations = await Promise.all(
    memberships.map(async (membership) => {
      const org = await ctx.db.get(membership.organizationId);
      return org ? { ...org, role: membership.role } : null;
    })
  );

  return organizations.filter(Boolean);
}

export const listForUser = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireAuthedUser(ctx);
    return listForUserCore(ctx, actor._id);
  },
});

/**
 * Get an organization the caller is a member of, by ID
 */
export const getById = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, args) => {
    if (!(await getCallerMembership(ctx, args.organizationId))) return null;
    return await ctx.db.get(args.organizationId);
  },
});

/**
 * Get an organization the caller is a member of, by slug
 */
export const getBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
    if (!organization) return null;
    // A non-member gets the same answer as a slug that does not exist.
    return (await getCallerMembership(ctx, organization._id))
      ? organization
      : null;
  },
});

/** The same lookup with the caller's role on it, for the dashboard. */
export const getBySlugForCurrentUser = query({
  args: { slug: v.string() },
  returns: v.union(organizationForMemberValidator, v.null()),
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
    if (!organization) return null;

    const membership = await getActiveMembership(
      ctx,
      organization._id,
      actor._id
    );
    if (!membership) return null;
    return { ...organization, role: membership.role };
  },
});

/** Authenticated member list for reactive dashboard clients. */
export const getMembersForCurrentUser = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(organizationMemberValidator),
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    const membership = await getActiveMembership(
      ctx,
      args.organizationId,
      actor._id
    );
    if (!membership) return [];

    const memberships = await ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .collect();
    const members = await Promise.all(
      memberships.map(async (member) => {
        const user = await ctx.db.get(member.userId);
        return user
          ? {
              _id: member._id,
              organizationId: member.organizationId,
              userId: member.userId,
              role: member.role,
              joinedAt: member.joinedAt,
              invitedBy: member.invitedBy,
              status: member.status,
              suspendedAt: member.suspendedAt,
              user: {
                _id: user._id,
                email: user.email,
                name: user.name,
                avatarUrl: user.avatarUrl,
              },
            }
          : null;
      })
    );
    return members.filter((member) => member !== null);
  },
});

export const getMemberCountForCurrentUser = query({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    const membership = await getActiveMembership(
      ctx,
      args.organizationId,
      actor._id
    );
    if (!membership) return 0;
    const members = await ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .take(1001);
    return members.length;
  },
});

/**
 * Internal version of getMembers for use in server-side actions (e.g., email sending).
 */
export const getMembersInternal = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, args) => {
    const memberships = await ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .collect();

    // Resolve notify eligibility here (queries have ctx.db; the consuming
    // email ACTION does not). Resolve each distinct slug ONCE before the
    // fan-out — a memo inside Promise.all would race past its own cache.
    const notifyMemo = new Map<string, boolean>();
    for (const membership of memberships) {
      const slug = normalizeOrgRole(membership.role);
      if (!notifyMemo.has(slug)) {
        const profile = await getRoleProfile(ctx, slug);
        notifyMemo.set(slug, hasCapability(profile, "notify.variable_changes"));
      }
    }
    const members = await Promise.all(
      memberships.map(async (membership) => {
        const user = await ctx.db.get(membership.userId);
        if (!user) return null;
        const slug = normalizeOrgRole(membership.role);
        return {
          ...membership,
          notifyVariableChanges: notifyMemo.get(slug) === true,
          user: {
            _id: user._id,
            email: user.email,
            name: user.name,
            avatarUrl: user.avatarUrl,
          },
        };
      })
    );

    return members.filter(Boolean);
  },
});

/**
 * Check if a user is a member of an organization
 */
async function getMembershipCore(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  userId: Id<"users">
) {
  const membership = await ctx.db
    .query("organizationMembers")
    .withIndex("by_org_and_user", (q) =>
      q.eq("organizationId", organizationId).eq("userId", userId)
    )
    .first();
  // A suspended member is denied everywhere this "am I a member / what's my
  // role" helper gates access (vault value reads in variables/values.ts, role
  // checks). They surface as a non-member; the hold screen learns their state
  // via securityHold.getMyMembershipStatus instead. This also means the
  // audit-only suspendReason/suspendedBy fields never reach the target.
  if (!membership || isSuspendedMembership(membership)) return null;
  return membership;
}

export const getMembership = query({
  args: {
    organizationId: v.id("organizations"),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    return getMembershipCore(ctx, args.organizationId, actor._id);
  },
});
