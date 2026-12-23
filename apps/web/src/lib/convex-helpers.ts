import { ConvexHttpClient } from "convex/browser";
import { api } from "@convex/_generated/api";
import type { Id, Doc } from "@convex/_generated/dataModel";

// Short-TTL cache for workosId → user row. ~30 API route handlers call
// getOrCreateConvexUser at the top of every request, each paying a
// users.me query for a row that changes ~never (profile edits only).
// 30s of per-server-instance staleness is harmless: ban/suspend enforcement
// happens inside Convex on every authed call regardless of this cache.
// ponytail: module-level Map, cleared by TTL only — the real fix is the
// auth-cutover (Stage 2/3) deleting these per-route lookups entirely.
const userCache = new Map<string, { user: Doc<"users">; expires: number }>();
const USER_CACHE_TTL_MS = 30_000;

/**
 * The signed-in user's Convex row, created on their first request. The row is
 * always the token's own: Convex reads the profile from WorkOS itself, so
 * `workosId` here is only the cache key.
 */
export async function getOrCreateConvexUser(
  authedConvex: ConvexHttpClient,
  workosId: string
): Promise<Doc<"users">> {
  const cached = userCache.get(workosId);
  if (cached && cached.expires > Date.now()) {
    return cached.user;
  }

  const convexUser =
    (await authedConvex.query(api.features.users.users.me, {})) ??
    (await authedConvex.action(api.features.users.users.syncFromWorkos, {}));

  if (!convexUser) {
    throw new Error("Failed to sync user");
  }

  userCache.set(workosId, {
    user: convexUser,
    expires: Date.now() + USER_CACHE_TTL_MS,
  });

  return convexUser;
}

/**
 * Check if the JWT-authenticated caller is a member of an organization
 * (web/session routes). The caller identity is derived server-side inside
 * Convex from the attached WorkOS token, so pass an already-authed client
 * (see createAuthedConvexClient). Returns the membership if found, null
 * otherwise.
 */
export async function checkOrganizationMembership(
  authedConvex: ConvexHttpClient,
  organizationId: Id<"organizations">
): Promise<Doc<"organizationMembers"> | null> {
  return await authedConvex.query(
    api.features.organizations.queries.getMembership,
    {
      organizationId,
    }
  );
}

/**
 * Get the organization that owns a project.
 *
 * Pass an AUTHED client (createAuthedConvexClient) — projects.getById
 * requires the caller's JWT identity and org membership, so the
 * unauthenticated singleton gets "not found" for every project.
 */
export async function getProjectOrganization(
  convex: ConvexHttpClient,
  projectId: Id<"projects">
): Promise<{
  project: Doc<"projects"> | null;
  organizationId: Id<"organizations"> | null;
}> {
  const project = await convex.query(api.features.projects.queries.getById, {
    projectId,
  });

  if (!project) {
    return { project: null, organizationId: null };
  }

  return { project, organizationId: project.organizationId };
}
