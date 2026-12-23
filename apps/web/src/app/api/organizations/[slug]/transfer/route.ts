import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextRequest, NextResponse } from "next/server";
import { createAuthedConvexClient } from "@/lib/convex-client";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { z } from "zod";
import { getOrCreateConvexUser } from "@/lib/convex-helpers";
import { createLogger } from "@/lib/logger";
import { resolveOrgBySlug } from "@/lib/org-slug-resolver";
import { handleApiError } from "@/lib/api-errors";

const log = createLogger("api/organizations/transfer");

const transferSchema = z.object({
  targetUserEmail: z.email("A valid email address is required"),
});

type RouteParams = { params: Promise<{ slug: string }> };

/**
 * POST /api/organizations/[slug]/transfer - Transfer organization ownership
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { user, accessToken } = await withAuth();

    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authed = createAuthedConvexClient(accessToken!);

    const { slug } = await params;
    const resolved = await resolveOrgBySlug(authed, slug);

    if (!resolved) {
      return NextResponse.json(
        { error: "Organization not found" },
        { status: 404 }
      );
    }

    const { organizationId } = resolved;

    const body = await request.json();
    const validation = transferSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.error.flatten() },
        { status: 400 }
      );
    }

    const { targetUserEmail } = validation.data;
    // Kept for its side effect: it ensures the caller has a Convex user row
    // before the mutation resolves their identity. The returned row is no
    // longer needed, because the self-transfer check moved into the mutation.
    await getOrCreateConvexUser(authed, user.id);

    // Authorization is enforced in the Convex mutation (assertOrgAction),
    // which also resolves the target address. There is deliberately no public
    // email lookup to call here: one would let any signed-in account probe
    // arbitrary addresses.

    // Execute the transfer. Denials come back as values, so the status code
    // is decided here rather than by matching an error message.
    const result = await authed.mutation(
      api.features.organizations.mutations.transferOwnership,
      { organizationId, targetUserEmail }
    );

    if (!result.ok) {
      return result.reason === "target_not_found"
        ? NextResponse.json(
            { error: "No user found with that email address" },
            { status: 404 }
          )
        : NextResponse.json(
            { error: "You cannot transfer ownership to yourself" },
            { status: 400 }
          );
    }

    return NextResponse.json({
      success: true,
      transferredTo: targetUserEmail,
    });
  } catch (error) {
    console.error("Error transferring organization:", error);
    return handleApiError(error, "Failed to transfer organization");
  }
}
