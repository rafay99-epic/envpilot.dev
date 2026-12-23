import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse } from "next/server";
import { createAuthedConvexClient } from "@/lib/convex-client";
import { api } from "@convex/_generated/api";
import { Id } from "@convex/_generated/dataModel";
import { z } from "zod";
import { resolveOrgBySlug } from "@/lib/org-slug-resolver";
import { revokeWorkosSessions } from "@/lib/workos-sessions";
import { reportApiError } from "@/lib/api-errors";

const CONVEX_ID_PATTERN = /^[a-z0-9]+$/i;

type RouteParams = { params: Promise<{ slug: string; userId: string }> };

/**
 * GET /api/organizations/[slug]/members/[userId]/sessions
 * List active CLI and extension sessions for a member.
 */
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { user, accessToken } = await withAuth();
    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    const { slug, userId } = await params;

    if (!CONVEX_ID_PATTERN.test(userId)) {
      return NextResponse.json(
        { error: "Invalid user ID format" },
        { status: 400 }
      );
    }

    const resolved = await resolveOrgBySlug(authed, slug);
    if (!resolved) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 }
      );
    }

    const { organizationId } = resolved;

    const sessions = await authed.query(
      api.features.organizations.memberSessions.getMemberSessions,
      {
        organizationId,
        targetUserId: userId as Id<"users">,
      }
    );

    return NextResponse.json(sessions);
  } catch (error) {
    reportApiError(
      error,
      "GET /api/organizations/[slug]/members/[userId]/sessions"
    );
    console.error("[SESSIONS] Error fetching sessions:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch sessions",
      },
      { status: 500 }
    );
  }
}

const revokeSchema = z.object({
  type: z.enum(["cli", "extension", "all"]),
  sessionId: z.string().optional(),
});

/**
 * DELETE /api/organizations/[slug]/members/[userId]/sessions
 * Revoke CLI token(s), extension session(s), or all sessions for a member.
 */
export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const { user, accessToken } = await withAuth();
    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    const { slug, userId } = await params;

    if (!CONVEX_ID_PATTERN.test(userId)) {
      return NextResponse.json(
        { error: "Invalid user ID format" },
        { status: 400 }
      );
    }

    const resolved = await resolveOrgBySlug(authed, slug);
    if (!resolved) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 }
      );
    }

    const { organizationId } = resolved;

    const body = await request.json();
    const parsed = revokeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request body", details: parsed.error.issues },
        { status: 400 }
      );
    }

    const { type, sessionId } = parsed.data;
    let revokedCount = 0;
    // WorkOS session ids returned by the mutations — revoked server-side below
    // so remote sign-out actually invalidates the device's refresh token.
    const workosSessionIds: Array<string | null | undefined> = [];

    if (type === "cli" && sessionId) {
      const result = await authed.mutation(
        api.features.organizations.memberSessions.revokeMemberCliToken,
        {
          organizationId,
          tokenId: sessionId as Id<"cliTokens">,
        }
      );
      workosSessionIds.push(result.sessionId);
      revokedCount = 1;
    } else if (type === "extension" && sessionId) {
      await authed.mutation(
        api.features.organizations.memberSessions.revokeMemberExtensionSession,
        {
          organizationId,
          projectAccessId: sessionId as Id<"projectAccess">,
        }
      );
      revokedCount = 1;
    } else if (type === "all") {
      const result = await authed.mutation(
        api.features.organizations.memberSessions.revokeAllMemberSessions,
        {
          organizationId,
          targetUserId: userId as Id<"users">,
        }
      );
      workosSessionIds.push(...(result.sessionIds ?? []));
      revokedCount = result.revokedCliTokens + result.revokedExtensionSessions;
    } else {
      return NextResponse.json(
        { error: "sessionId is required for single revocation" },
        { status: 400 }
      );
    }

    // Revoke the WorkOS sessions so the devices' refresh tokens stop working
    // (the Convex rows are display/scoping records only).
    await revokeWorkosSessions(workosSessionIds);

    return NextResponse.json({ success: true, revokedCount });
  } catch (error) {
    reportApiError(
      error,
      "DELETE /api/organizations/[slug]/members/[userId]/sessions"
    );
    console.error("[SESSIONS] Error revoking sessions:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to revoke sessions",
      },
      { status: 500 }
    );
  }
}
