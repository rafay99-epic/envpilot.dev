import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse } from "next/server";
import { createAuthedConvexClient } from "@/lib/convex-client";
import { api } from "@convex/_generated/api";
import { getOrCreateConvexUser } from "@/lib/convex-helpers";
import { revokeWorkosSessions } from "@/lib/workos-sessions";
import { reportApiError } from "@/lib/api-errors";

/**
 * GET /api/users/me/sessions - Get current user's active sessions
 */
export async function GET() {
  try {
    const { user, accessToken } = await withAuth();

    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    // Ensure the `users` row exists so the session JWT resolves server-side.
    await getOrCreateConvexUser(authed, user.id);
    const sessions = await authed.query(
      api.features.users.users.getOwnSessions,
      {}
    );

    return NextResponse.json(sessions);
  } catch (error) {
    reportApiError(error, "GET /api/users/me/sessions");
    console.error("Error fetching sessions:", error);
    return NextResponse.json(
      { error: "Failed to fetch sessions" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/users/me/sessions - Revoke all active sessions
 */
export async function DELETE() {
  try {
    const { user, accessToken } = await withAuth();

    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    // Ensure the `users` row exists so the session JWT resolves server-side.
    await getOrCreateConvexUser(authed, user.id);
    const result = await authed.mutation(
      api.features.users.users.revokeOwnSessions,
      {}
    );

    // Revoke the WorkOS sessions too, so device refresh tokens actually stop
    // working (the Convex rows above are display/scoping records only).
    await revokeWorkosSessions(result.sessionIds ?? []);

    return NextResponse.json({ success: true, revoked: result.revoked });
  } catch (error) {
    reportApiError(error, "DELETE /api/users/me/sessions");
    console.error("Error revoking sessions:", error);
    return NextResponse.json(
      { error: "Failed to revoke sessions" },
      { status: 500 }
    );
  }
}
