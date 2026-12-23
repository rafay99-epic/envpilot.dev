import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse } from "next/server";
import { createAuthedConvexClient } from "@/lib/convex-client";
import { api } from "@convex/_generated/api";
import { reportApiError } from "@/lib/api-errors";

/**
 * POST /api/users/sync - Refresh the caller's Convex user from WorkOS
 */
export async function POST() {
  try {
    const { user, accessToken } = await withAuth();

    if (!user || !accessToken) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const synced = await createAuthedConvexClient(accessToken).action(
      api.features.users.users.syncFromWorkos,
      {}
    );

    return NextResponse.json({ userId: synced?._id, synced: true });
  } catch (error) {
    reportApiError(error, "POST /api/users/sync");
    console.error("Error syncing user:", error);
    return NextResponse.json({ error: "Failed to sync user" }, { status: 500 });
  }
}
