import { ConvexError, v } from "convex/values";
import {
  action,
  internalMutation,
  type MutationCtx,
} from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { requireAuthedUser } from "../../lib/identity";
import { rateLimiter } from "../../lib/rateLimits";
import {
  assertCanAssignRoleAsync,
  assertOrgAction,
  getRoleProfile,
} from "../../lib/authz";

const emails = internal.features.emails.emails;

/** How emails name a person. */
export function displayName(
  user: Doc<"users"> | null,
  fallback: string
): string {
  return user?.name || user?.email || fallback;
}

/** Email every other member that someone joined, left or changed role. */
export async function notifyMemberUpdate(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    subjectUserId: Id<"users">;
    updateType: "added" | "removed" | "role_changed";
    role?: string;
  }
): Promise<void> {
  const [organization, subject, members] = await Promise.all([
    ctx.db.get(args.organizationId),
    ctx.db.get(args.subjectUserId),
    ctx.db
      .query("organizationMembers")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId)
      )
      .collect(),
  ]);
  if (!organization) return;
  const role = args.role
    ? (await getRoleProfile(ctx, args.role)).displayName
    : undefined;

  for (const member of members) {
    if (member.userId === args.subjectUserId) continue;
    const user = await ctx.db.get(member.userId);
    if (!user?.email) continue;
    // The email action checks the recipient's notification preference.
    await ctx.scheduler.runAfter(0, emails.sendMemberUpdateEmail, {
      userId: user._id,
      to: user.email,
      organizationName: organization.name,
      memberName: displayName(subject, "A member"),
      updateType: args.updateType,
      role,
    });
  }
}

/** Email a member that an administrator signed their devices out. */
export async function notifySessionsRevoked(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    targetUserId: Id<"users">;
    revokedBy: Doc<"users">;
    revokedType: "cli" | "extension" | "all";
    revokedCount: number;
  }
): Promise<void> {
  if (args.revokedCount === 0) return;
  const [organization, target] = await Promise.all([
    ctx.db.get(args.organizationId),
    ctx.db.get(args.targetUserId),
  ]);
  if (!organization || !target?.email) return;
  await ctx.scheduler.runAfter(0, emails.sendSessionRevocationEmail, {
    to: target.email,
    organizationName: organization.name,
    revokedByName: displayName(args.revokedBy, "An administrator"),
    revokedType: args.revokedType,
    revokedCount: args.revokedCount,
  });
}

/** Authorizes an invitation email and returns what it says. */
export const _prepareInvitationEmail = internalMutation({
  args: { invitationId: v.id("invitations") },
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    const invitation = await ctx.db.get(args.invitationId);
    if (!invitation) throw new ConvexError("Invitation not found");
    const { membership } = await assertOrgAction(
      ctx,
      actor._id,
      invitation.organizationId,
      "org:invite_member"
    );
    await assertCanAssignRoleAsync(ctx, membership.role, invitation.role);
    if (invitation.status !== "pending" || invitation.expiresAt < Date.now()) {
      throw new ConvexError("Invitation is no longer pending");
    }
    await rateLimiter.limit(ctx, "invitationEmail", {
      key: invitation.organizationId,
      throws: true,
    });
    const organization = await ctx.db.get(invitation.organizationId);
    if (!organization) throw new ConvexError("Organization not found");
    return {
      to: invitation.email,
      inviterName: displayName(actor, "A team member"),
      organizationName: organization.name,
      role: invitation.role,
      token: invitation.token,
      expiresAt: invitation.expiresAt,
    };
  },
});

/**
 * Email a pending invitation. An action, unlike the other notices, so the
 * inviter learns whether it went out and can share the link by hand.
 */
export const sendInvitationEmail = action({
  args: { invitationId: v.id("invitations") },
  returns: v.object({ success: v.boolean(), error: v.optional(v.string()) }),
  handler: async (ctx, args): Promise<{ success: boolean; error?: string }> => {
    const email = await ctx.runMutation(
      internal.features.organizations.notifications._prepareInvitationEmail,
      args
    );
    const { success, error } = await ctx.runAction(
      emails.sendInvitationEmail,
      email
    );
    return { success, error };
  },
});
