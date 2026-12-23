import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse } from "next/server";
import { createAuthedConvexClient } from "@/lib/convex-client";
import { api } from "@convex/_generated/api";
import { Id } from "@convex/_generated/dataModel";
import { getOrCreateConvexUser } from "@/lib/convex-helpers";
import { resolveOrgBySlug } from "@/lib/org-slug-resolver";
import { handleApiError, sanitizeConvexError } from "@/lib/api-errors";

type RouteParams = { params: Promise<{ slug: string; invitationId: string }> };

/**
 * DELETE /api/organizations/[slug]/invitations/[invitationId] - Cancel an invitation
 */
export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const { user, accessToken } = await withAuth();

    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    const resolvedParams = await params;
    const resolved = await resolveOrgBySlug(authed, resolvedParams.slug);

    if (!resolved) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 }
      );
    }

    const { organizationId } = resolved;
    const invitationId = resolvedParams.invitationId as Id<"invitations">;

    // Ensure the `users` row exists so the session JWT identity resolves in the
    // authenticated Convex calls below (authorization + actor derivation happen
    // server-side via requireAuthedUser / assertOrgAction).
    await getOrCreateConvexUser(authed, user.id);

    // Verify invitation belongs to this organization before cancelling
    const invitations = await authed.query(
      api.features.organizations.invitations.listPendingByOrganization,
      {
        organizationId,
      }
    );

    const invitation = invitations.find((inv) => inv._id === invitationId);

    if (!invitation) {
      return NextResponse.json(
        { error: "Invitation not found in this organization" },
        { status: 404 }
      );
    }

    await authed.mutation(api.features.organizations.invitations.cancel, {
      invitationId,
    });

    return NextResponse.json({ cancelled: true });
  } catch (error) {
    console.error("Error cancelling invitation:", error);
    return handleApiError(error, "Failed to cancel invitation");
  }
}

/**
 * POST /api/organizations/[slug]/invitations/[invitationId]/resend - Resend an invitation
 */
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const { user, accessToken } = await withAuth();

    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    const resolvedParams = await params;
    const resolved = await resolveOrgBySlug(authed, resolvedParams.slug);

    if (!resolved) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 }
      );
    }

    const { organizationId } = resolved;
    const invitationId = resolvedParams.invitationId as Id<"invitations">;

    // The `users` row must exist before the session identity resolves.
    await getOrCreateConvexUser(authed, user.id);

    // Get invitation details before resending
    const invitations = await authed.query(
      api.features.organizations.invitations.listPendingByOrganization,
      {
        organizationId,
      }
    );

    const invitation = invitations.find((inv) => inv._id === invitationId);

    if (!invitation) {
      return NextResponse.json(
        { error: "Invitation not found or not pending" },
        { status: 404 }
      );
    }

    await authed.mutation(api.features.organizations.invitations.resend, {
      invitationId,
    });

    // The invitation is re-armed either way: report a failed send, not throw.
    const emailResult = await authed
      .action(api.features.organizations.notifications.sendInvitationEmail, {
        invitationId,
      })
      .catch((error: unknown) => ({
        success: false,
        error: sanitizeConvexError(error),
      }));

    if (!emailResult.success) {
      console.warn("Failed to send invitation email:", emailResult.error);
    }

    return NextResponse.json({
      resent: true,
      emailSent: emailResult.success,
    });
  } catch (error) {
    console.error("Error resending invitation:", error);
    return handleApiError(error, "Failed to resend invitation");
  }
}
