import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { assertProjectCapability, assertRowCapability } from "../../lib/authz";
import { auditSharedWrite, createAuditLog } from "../../lib/audit";
import {
  appliesToOf,
  assertLiveReach,
  findSharedHolder,
  isSharedHolder,
  isWorkspace,
  reachedProjects,
  reaches,
  type Reach,
} from "../../lib/projectKind";
import { assertProtectedWrite } from "../../lib/protection";
import { revokeSharesForResource } from "../sharing/helpers";
import { cancelPendingForTarget } from "../changeRequests/mutations";
import {
  assertUnchangedSince,
  assertWithinEnvironmentScope,
  environmentConflictMessage,
  findEnvironmentConflicts,
} from "../variables/helpers";
import { checkSharedLimit } from "../variables/mutations";

/**
 * Move own copies of a key to the trash because a shared row now carries the
 * value for their project. Protection is not re-checked per copy: the shared
 * write that replaces them was already checked across every project it
 * reaches, these ones included. Each copy still needs the delete right in
 * its own project.
 *
 * The ids come from a plan (or a stored proposal), so each is re-validated.
 * An id outside the organization or not an own row is refused outright: no
 * honest plan produces one. A copy that merely changed since the plan (its
 * project left or dropped out of the reach, its key or environments moved,
 * or it was edited since the plan saw it) is, on the approval path
 * (`approval`), kept as that
 * project's own value and audited, since project-wins already handles it.
 * On the direct path every copy must still be exactly what the plan saw
 * (`planned`: its last write then); anything else refuses the whole write,
 * so a value edited after the clash check is never thrown away.
 */
export async function trashOwnCopies(
  ctx: MutationCtx,
  args: {
    ids: readonly Id<"environmentVariables">[];
    key: string;
    actorId: Id<"users">;
    shared: {
      organizationId: Id<"organizations">;
      appliesTo: readonly Id<"projects">[] | undefined;
      environments: readonly string[];
    };
    approval?: { requestId: Id<"changeRequests">; filedAt: number };
    /** Direct path: each copy's updatedAt when the plan read it. */
    planned?: ReadonlyMap<Id<"environmentVariables">, number>;
  }
): Promise<void> {
  for (const id of args.ids) {
    const row = await ctx.db.get(id);
    if (!row || row.deletedAt !== undefined) continue;
    const project = await ctx.db.get(row.projectId);
    if (
      !project ||
      isWorkspace(project) ||
      project.organizationId !== args.shared.organizationId
    ) {
      throw new ConvexError(
        `"${args.key}" is not a copy this write can replace.`
      );
    }
    if (
      args.approval === undefined &&
      args.planned?.get(id) !== row.updatedAt
    ) {
      throw new ConvexError(
        `${args.key} changed in ${project.name} since you checked. Review the changes and try again.`
      );
    }
    const stale =
      project.deletedAt !== undefined ||
      !reaches(args.shared.appliesTo, project._id) ||
      row.key !== args.key ||
      !row.environments.every((env) =>
        args.shared.environments.includes(env)
      ) ||
      (args.approval !== undefined &&
        // The planned write time when the proposal recorded one (it is
        // captured at the clash check, before filing); else filing time.
        (args.planned?.has(id)
          ? row.updatedAt !== args.planned.get(id)
          : row.updatedAt > args.approval.filedAt));
    if (stale) {
      if (args.approval === undefined) {
        throw new ConvexError(
          `"${args.key}" changed while sharing. Try again.`
        );
      }
      await createAuditLog(ctx, {
        organizationId: project.organizationId,
        projectId: project._id,
        variableId: row._id,
        userId: args.actorId,
        action: "change.applied",
        details: {
          requestId: args.approval.requestId,
          key: row.key,
          keptOwnValue: true,
          reason: "changed after the request was filed",
        },
        resourceType: "variable",
      });
      continue;
    }
    try {
      await assertProjectCapability(
        ctx,
        args.actorId,
        project._id,
        "project.variables.delete",
        project
      );
    } catch {
      throw new ConvexError(
        `Replacing "${args.key}" in "${project.name}" needs the "project.variables.delete" permission there.`
      );
    }

    await trashRow(ctx, row, project, args.actorId, "replaced by shared", {
      replacedByShared: true,
    });
  }
}

/**
 * Soft-delete one variable row with the same side effects as removeCore
 * (grants revoked, share links revoked, pending proposals canceled, audited)
 * for system paths that have already authorized the write.
 */
async function trashRow(
  ctx: MutationCtx,
  row: Doc<"environmentVariables">,
  project: Doc<"projects">,
  actorId: Id<"users">,
  reason: string,
  details: Record<string, unknown>
): Promise<void> {
  const now = Date.now();
  await ctx.db.patch(row._id, { deletedAt: now, updatedAt: now });
  const grants = await ctx.db
    .query("variablePermissions")
    .withIndex("by_variable", (q) => q.eq("variableId", row._id))
    .collect();
  for (const grant of grants) {
    if (!grant.isActive) continue;
    await ctx.db.patch(grant._id, {
      isActive: false,
      revokedAt: now,
      revokedBy: actorId,
    });
  }
  await revokeSharesForResource(ctx, {
    resourceType: "variable",
    variableId: row._id,
    actorId,
  });
  await cancelPendingForTarget(ctx, row._id, actorId, reason);
  await createAuditLog(ctx, {
    organizationId: project.organizationId,
    projectId: project._id,
    variableId: row._id,
    userId: actorId,
    action: "variable.deleted",
    details: { key: row.key, environments: row.environments, ...details },
    involvesSensitiveData: row.isSensitive,
    resourceType: "variable",
  });
}

/** Holder rows read per prune page. */
const PRUNE_PAGE = 64;

/**
 * A project left the organization (deleted, or moved to another one): drop
 * it from every shared row that names it. A row left reaching no live
 * project goes to the trash, so it stops holding a limit slot and its key.
 * Rows that reach every project need nothing; that reach is resolved live.
 *
 * One bounded page per call; the caller keeps the cursor and calls again
 * until `done` (Convex allows one paginated read per function).
 */
export async function pruneProjectFromSharedRowsPage(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    projectId: Id<"projects">;
    actorId: Id<"users">;
    cursor: string | null;
  }
): Promise<{ done: boolean; cursor: string }> {
  const holder = await findSharedHolder(ctx.db, args.organizationId);
  if (!holder) return { done: true, cursor: "" };
  const page = await ctx.db
    .query("environmentVariables")
    .withIndex("by_project_deleted", (q) =>
      q.eq("projectId", holder._id).eq("deletedAt", undefined)
    )
    .paginate({ cursor: args.cursor, numItems: PRUNE_PAGE });
  for (const row of page.page) {
    if (!row.appliesTo?.includes(args.projectId)) continue;
    const live = (
      await reachedProjects(ctx.db, args.organizationId, row.appliesTo)
    )
      .map((project) => project._id)
      .filter((id) => id !== args.projectId);
    if (live.length > 0) {
      await ctx.db.patch(row._id, { appliesTo: live, updatedAt: Date.now() });
      continue;
    }
    await trashRow(ctx, row, holder, args.actorId, "no project left", {
      noProjectLeft: true,
    });
  }
  return { done: page.isDone, cursor: page.continueCursor };
}

/**
 * Turn an own variable into a shared one: the row itself moves onto the
 * holder with the chosen reach, so its value, versions and grants come with
 * it and no secret is re-encrypted. Callers compare values first (the
 * makeShared action); this re-checks everything that can change between
 * that comparison and the write.
 */
export async function adoptIntoHolderCore(
  ctx: MutationCtx,
  args: {
    holderId: Id<"projects">;
    survivorId: Id<"environmentVariables">;
    duplicateIds: readonly Id<"environmentVariables">[];
    key: string;
    reach: Reach;
    actorId: Id<"users">;
    viaRequestId?: Id<"changeRequests">;
    /** Direct path: each duplicate's updatedAt when the plan read it. */
    planned?: ReadonlyMap<Id<"environmentVariables">, number>;
    /** The source row's version the editor opened. */
    expectedVersion?: number;
  }
): Promise<null> {
  const holder = await ctx.db.get(args.holderId);
  if (!holder || holder.deletedAt || !isSharedHolder(holder)) {
    throw new ConvexError("Shared variables are not set up for this project.");
  }
  const survivor = await ctx.db.get(args.survivorId);
  const source = survivor ? await ctx.db.get(survivor.projectId) : null;
  if (
    !survivor ||
    survivor.deletedAt ||
    survivor.key !== args.key ||
    !source ||
    // A project being deleted keeps its rows for the deletion worker.
    source.deletedAt !== undefined ||
    isWorkspace(source) ||
    source.organizationId !== holder.organizationId
  ) {
    throw new ConvexError(`"${args.key}" is no longer available to share.`);
  }

  const appliesTo = appliesToOf(args.reach);
  await assertLiveReach(ctx.db, holder.organizationId, appliesTo);
  if (appliesTo !== undefined && !appliesTo.includes(source._id)) {
    throw new ConvexError(
      `"${source.name}" must stay in the list: the value it has today is the one being shared.`
    );
  }
  const auth = await assertRowCapability(
    ctx,
    args.actorId,
    holder,
    appliesTo,
    "project.variables.update"
  );
  // The intersection of the caller's scope across every reached project.
  assertWithinEnvironmentScope(auth.environmentScope, survivor.environments);
  // In this transaction, after authorization: the race guard behind the
  // plan's earlier check.
  assertUnchangedSince(survivor.key, survivor.version, args.expectedVersion);
  await assertProtectedWrite(ctx, {
    project: holder,
    envs: survivor.environments,
    actorId: args.actorId,
    resourceType: "variable",
    targetId: args.survivorId,
    viaRequestId: args.viaRequestId,
    reach: [args.reach],
  });

  const limit = await checkSharedLimit(ctx, holder);
  if (!limit.allowed) throw new ConvexError(limit.reason!);

  const clashes = await findEnvironmentConflicts(ctx, {
    projectId: holder._id,
    key: survivor.key,
    environments: survivor.environments,
  });
  if (clashes.length > 0) {
    throw new ConvexError(environmentConflictMessage(survivor.key, clashes));
  }

  const request = args.viaRequestId
    ? await ctx.db.get(args.viaRequestId)
    : null;
  await trashOwnCopies(ctx, {
    ids: args.duplicateIds.filter((id) => id !== args.survivorId),
    key: args.key,
    actorId: args.actorId,
    shared: {
      organizationId: holder.organizationId,
      appliesTo,
      environments: survivor.environments,
    },
    approval: request
      ? { requestId: request._id, filedAt: request.createdAt }
      : undefined,
    planned: args.planned,
  });

  const now = Date.now();
  await ctx.db.patch(args.survivorId, {
    projectId: holder._id,
    appliesTo,
    updatedAt: now,
  });

  await createAuditLog(ctx, {
    organizationId: holder.organizationId,
    projectId: source._id,
    variableId: args.survivorId,
    userId: args.actorId,
    action: "workspace.variable_adopted",
    details: {
      key: args.key,
      reach: args.reach,
      duplicatesRemoved: args.duplicateIds.length,
      viaRequestId: args.viaRequestId,
    },
  });
  await auditSharedWrite(ctx, {
    project: holder,
    variable: { ...survivor, appliesTo },
    userId: args.actorId,
    action: "variable.updated",
  });
  return null;
}
