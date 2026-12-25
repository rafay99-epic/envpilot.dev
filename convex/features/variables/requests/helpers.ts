import { ConvexError } from "convex/values";
import { MutationCtx, QueryCtx } from "../../../_generated/server";
import { Id } from "../../../_generated/dataModel";
import { assertOrgMembership, assertProjectAction } from "../../../lib/authz";

export async function getProjectAndOrgRole(
  ctx: MutationCtx | QueryCtx,
  projectId: Id<"projects">,
  userId: Id<"users">
) {
  const project = await ctx.db.get(projectId);
  if (!project || project.deletedAt) {
    throw new ConvexError("Project not found");
  }

  const { membership } = await assertOrgMembership(
    ctx,
    userId,
    project.organizationId
  );

  return { project, orgRole: membership.role };
}

/**
 * Non-throwing check: can this user review (approve/reject) requests?
 * Reviewers are owners, or PMs/team leads assigned to the project.
 */
export async function canReviewRequests(
  ctx: MutationCtx | QueryCtx,
  userId: Id<"users">,
  projectId: Id<"projects">
): Promise<boolean> {
  try {
    // Dedicated review action: reviewing is a people-power, decoupled from
    // blanket variable write so write-roles and reviewer-roles can differ.
    await assertProjectAction(
      ctx,
      userId,
      projectId,
      "project:review_requests"
    );
    return true;
  } catch (err) {
    console.error("variableRequests.canReviewRequests.denied", {
      projectId,
      userId,
      error: String(err),
    });
    return false;
  }
}
