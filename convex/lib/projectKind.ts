import { ConvexError } from "convex/values";
import type { DatabaseReader, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/**
 * A WORKSPACE is a project row that owns variables several projects share.
 *
 * THE single definition of that distinction. A workspace must never appear in
 * a project listing, a project count, or a client pull, and the way to keep
 * that true as new listings are written is for every one of them to come
 * through here rather than re-deriving `kind === "workspace"` by hand.
 *
 * Each organization has exactly one: the SHARED HOLDER, created lazily the
 * first time a variable is shared. Rows on it carry their own reach in
 * `appliesTo` (absent = every active project in the organization).
 */

export const WORKSPACE_KIND = "workspace";

/**
 * Slug of the one holder per organization. Real project slugs must match
 * /^[a-z0-9-]+$/, so the underscore keeps it out of their namespace, and a
 * legacy per-group workspace (slug `<name>-<ts>`) never matches it.
 */
export const SHARED_HOLDER_SLUG = "_shared-variables";

/** A project row that holds shared variables rather than a real project. */
export function isWorkspace(project: Doc<"projects">): boolean {
  return project.kind === WORKSPACE_KIND;
}

export function isSharedHolder(project: Doc<"projects">): boolean {
  return isWorkspace(project) && project.slug === SHARED_HOLDER_SLUG;
}

/**
 * Indexed range over an organization's real projects: active, and never a
 * workspace. Returns the query builder so callers keep their own
 * `.collect()` / `.take()` / `.paginate()` and their own read bounds.
 *
 * `kind` sits before `deletedAt` in the index so `eq("kind", undefined)`
 * prunes workspaces in the index rather than in memory.
 */
export function activeProjectsQuery(
  db: DatabaseReader,
  organizationId: Id<"organizations">
) {
  return db
    .query("projects")
    .withIndex("by_org_kind_deleted", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("kind", undefined)
        .eq("deletedAt", undefined)
    );
}

/** Indexed range over an organization's active workspace rows. */
export function activeWorkspacesQuery(
  db: DatabaseReader,
  organizationId: Id<"organizations">
) {
  return db
    .query("projects")
    .withIndex("by_org_kind_deleted", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("kind", WORKSPACE_KIND)
        .eq("deletedAt", undefined)
    );
}

/** The organization's shared holder, or null before anything was shared. */
export async function findSharedHolder(
  db: DatabaseReader,
  organizationId: Id<"organizations">
): Promise<Doc<"projects"> | null> {
  const holder = await db
    .query("projects")
    .withIndex("by_org_slug_deleted", (q) =>
      q
        .eq("organizationId", organizationId)
        .eq("slug", SHARED_HOLDER_SLUG)
        .eq("deletedAt", undefined)
    )
    .first();
  return holder && isWorkspace(holder) ? holder : null;
}

export async function getOrCreateSharedHolder(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  actorId: Id<"users">
): Promise<Doc<"projects">> {
  const existing = await findSharedHolder(ctx.db, organizationId);
  if (existing) return existing;
  const now = Date.now();
  const holderId = await ctx.db.insert("projects", {
    name: "Shared variables",
    slug: SHARED_HOLDER_SLUG,
    organizationId,
    kind: WORKSPACE_KIND,
    createdBy: actorId,
    createdAt: now,
    updatedAt: now,
  });
  return (await ctx.db.get(holderId))!;
}

/** Where a shared row applies. Stored as `appliesTo`: absent = "all". */
export type Reach = "all" | Id<"projects">[];

export function reachOf(
  appliesTo: readonly Id<"projects">[] | undefined
): Reach {
  return appliesTo === undefined ? "all" : [...appliesTo];
}

export function appliesToOf(reach: Reach): Id<"projects">[] | undefined {
  return reach === "all" ? undefined : [...new Set(reach)];
}

/** Does a shared row with this `appliesTo` reach the project? */
export function reaches(
  appliesTo: readonly Id<"projects">[] | undefined,
  projectId: Id<"projects">
): boolean {
  return appliesTo === undefined || appliesTo.includes(projectId);
}

/**
 * The live projects a shared row reaches. Authorization, protection and the
 * audit fan-out on a shared row are decided against these, never against the
 * holder row itself. Ids that were deleted or moved to another organization
 * drop out here.
 */
export async function reachedProjects(
  db: DatabaseReader,
  organizationId: Id<"organizations">,
  appliesTo: readonly Id<"projects">[] | undefined
): Promise<Doc<"projects">[]> {
  if (appliesTo === undefined) {
    return await activeProjectsQuery(db, organizationId).collect();
  }
  const projects: Doc<"projects">[] = [];
  for (const projectId of new Set(appliesTo)) {
    const project = await db.get(projectId);
    if (
      project &&
      !project.deletedAt &&
      !isWorkspace(project) &&
      project.organizationId === organizationId
    ) {
      projects.push(project);
    }
  }
  return projects;
}

/** Every live project any of these reaches cover, once each. */
export async function projectsInReaches(
  db: DatabaseReader,
  organizationId: Id<"organizations">,
  reachList: readonly Reach[]
): Promise<Doc<"projects">[]> {
  const byId = new Map<Id<"projects">, Doc<"projects">>();
  for (const reach of reachList) {
    for (const project of await reachedProjects(
      db,
      organizationId,
      appliesToOf(reach)
    )) {
      byId.set(project._id, project);
    }
  }
  return [...byId.values()];
}

/**
 * An explicit reach must name only live real projects of the holder's
 * organization, and at least one. reachedProjects drops anything else
 * silently, which is right when reading and wrong when writing: a stale or
 * foreign id would be stored and come back to life later.
 */
export async function assertLiveReach(
  db: DatabaseReader,
  organizationId: Id<"organizations">,
  appliesTo: readonly Id<"projects">[] | undefined
): Promise<void> {
  if (appliesTo === undefined) return;
  const unique = [...new Set(appliesTo)];
  if (unique.length === 0) {
    throw new ConvexError("Pick at least one project to share with.");
  }
  const live = await reachedProjects(db, organizationId, unique);
  if (live.length !== unique.length) {
    throw new ConvexError("One of the picked projects is not available.");
  }
}

/**
 * The projects a shared row reaches, for someone who can open only some of
 * them: those by name, the rest as a number.
 */
export function visibleReach<P extends Pick<Doc<"projects">, "_id" | "name">>(
  appliesTo: readonly Id<"projects">[] | undefined,
  liveProjects: readonly P[],
  openable: ReadonlySet<Id<"projects">>
): { projects: { _id: Id<"projects">; name: string }[]; hiddenCount: number } {
  const reached = liveProjects.filter((p) => reaches(appliesTo, p._id));
  const projects = reached
    .filter((p) => openable.has(p._id))
    .map(({ _id, name }) => ({ _id, name }));
  return { projects, hiddenCount: reached.length - projects.length };
}
