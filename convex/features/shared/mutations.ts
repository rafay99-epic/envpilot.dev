import { v, ConvexError } from "convex/values";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireAuthedUser } from "../../lib/identity";
import { protectedEnvironmentsIn } from "../../lib/protection";
import { fileChangeRequest } from "../changeRequests/mutations";
import { internal } from "../../_generated/api";
import {
  appliesToOf,
  findSharedHolder,
  getOrCreateSharedHolder,
  isSharedHolder,
  isWorkspace,
  reachedProjects,
  reaches,
} from "../../lib/projectKind";
import { createCore, removeCore, updateCore } from "../variables/mutations";
import {
  adoptIntoHolderCore,
  pruneProjectFromSharedRowsPage,
  trashOwnCopies,
} from "./core";
import { reachValidator, toReach } from "./queries";

/**
 * Writes on shared variables. Each goes through the variable cores, which
 * authorize across every project the row reaches and refuse a protected
 * environment with PROTECTED_ENVIRONMENT; the client files the change
 * request against `forProject().holderId`, exactly as for a project row.
 */

async function loadShared(
  ctx: MutationCtx,
  variableId: Id<"environmentVariables">
): Promise<{ row: Doc<"environmentVariables">; holder: Doc<"projects"> }> {
  const row = await ctx.db.get(variableId);
  const holder = row ? await ctx.db.get(row.projectId) : null;
  if (
    !row ||
    row.deletedAt !== undefined ||
    !holder ||
    !isSharedHolder(holder)
  ) {
    throw new ConvexError("Shared variable not found");
  }
  return { row, holder };
}

/**
 * The project a per-project edit names: a live real project of the holder's
 * organization that the row reaches. Anything else (the holder itself, a
 * deleted or foreign project) is refused before own rows are looked up.
 */
async function assertReachedProject(
  ctx: MutationCtx,
  holder: Doc<"projects">,
  row: Doc<"environmentVariables">,
  projectId: Id<"projects">
): Promise<void> {
  const project = await ctx.db.get(projectId);
  if (
    !project ||
    project.deletedAt !== undefined ||
    isWorkspace(project) ||
    project.organizationId !== holder.organizationId ||
    !reaches(row.appliesTo, projectId)
  ) {
    throw new ConvexError("That project does not use this shared variable.");
  }
}

/** Add or remove projects, or switch to every project. */
export const setReach = mutation({
  args: {
    variableId: v.id("environmentVariables"),
    reach: reachValidator,
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const actor = await requireAuthedUser(ctx);
    await loadShared(ctx, args.variableId);
    await updateCore(ctx, {
      variableId: args.variableId,
      reach: toReach(args.reach),
      updatedBy: actor._id,
      changeReason: "Changed the projects it reaches",
    });
    return null;
  },
});

/**
 * Stop one project reading a shared variable. An every-project row becomes
 * the explicit list of the others, so projects created later no longer get
 * it. Removing the last live project moves the row to the trash.
 */
export const removeFromProject = mutation({
  args: {
    variableId: v.id("environmentVariables"),
    projectId: v.id("projects"),
  },
  returns: v.object({ trashed: v.boolean() }),
  handler: async (ctx, args): Promise<{ trashed: boolean }> => {
    const actor = await requireAuthedUser(ctx);
    const { row, holder } = await loadShared(ctx, args.variableId);
    await assertReachedProject(ctx, holder, row, args.projectId);
    // Live projects only: ids of deleted or moved projects drop out here.
    const current = (
      await reachedProjects(ctx.db, holder.organizationId, row.appliesTo)
    ).map((project) => project._id);
    const remaining = current.filter((id) => id !== args.projectId);
    if (remaining.length === 0) {
      await removeCore(ctx, {
        variableId: args.variableId,
        deletedBy: actor._id,
      });
      return { trashed: true };
    }
    await updateCore(ctx, {
      variableId: args.variableId,
      reach: remaining,
      updatedBy: actor._id,
      changeReason: "Removed from a project",
    });
    return { trashed: false };
  },
});

/** Trash a shared variable everywhere. Restore keeps its reach. */
export const remove = mutation({
  args: { variableId: v.id("environmentVariables") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const actor = await requireAuthedUser(ctx);
    await loadShared(ctx, args.variableId);
    await removeCore(ctx, {
      variableId: args.variableId,
      deletedBy: actor._id,
    });
    return null;
  },
});

/**
 * Drop this project's own value for a shared key so the shared value applies
 * again. An own row that also covers environments the shared row does not
 * keeps those and only loses the overlap.
 */
export const revertToShared = mutation({
  args: {
    projectId: v.id("projects"),
    variableId: v.id("environmentVariables"),
  },
  returns: v.object({ removed: v.number(), narrowed: v.number() }),
  handler: async (
    ctx,
    args
  ): Promise<{ removed: number; narrowed: number }> => {
    const actor = await requireAuthedUser(ctx);
    const { row, holder } = await loadShared(ctx, args.variableId);
    await assertReachedProject(ctx, holder, row, args.projectId);
    const own = (
      await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_and_key", (q) =>
          q.eq("projectId", args.projectId).eq("key", row.key)
        )
        .collect()
    ).filter(
      (candidate) =>
        candidate.deletedAt === undefined &&
        candidate.environments.some((env) => row.environments.includes(env))
    );
    let removed = 0;
    let narrowed = 0;
    for (const candidate of own) {
      const kept = candidate.environments.filter(
        (env) => !row.environments.includes(env)
      );
      if (kept.length === 0) {
        await removeCore(ctx, {
          variableId: candidate._id,
          deletedBy: actor._id,
        });
        removed++;
      } else {
        await updateCore(ctx, {
          variableId: candidate._id,
          environments: kept,
          updatedBy: actor._id,
          changeReason: "Uses the shared value in the other environments",
        });
        narrowed++;
      }
    }
    return { removed, narrowed };
  },
});

/**
 * Give one own row back to every shared value it shadows, in ONE mutation:
 * the environments any live shared row of the same key covers in this
 * project leave the own row (it goes to the trash when none are left). All
 * or nothing. When the own row touches a protected environment, the server
 * files the change request itself with exactly that narrowing (an update
 * with the remaining environments, or a delete), so the client never has to
 * work it out.
 */
export const revertAllToShared = mutation({
  args: {
    projectId: v.id("projects"),
    ownVariableId: v.id("environmentVariables"),
  },
  returns: v.union(
    v.object({ removed: v.boolean(), kept: v.array(v.string()) }),
    v.object({
      requested: v.literal(true),
      requestId: v.id("changeRequests"),
    })
  ),
  handler: async (
    ctx,
    args
  ): Promise<
    | { removed: boolean; kept: string[] }
    | { requested: true; requestId: Id<"changeRequests"> }
  > => {
    const actor = await requireAuthedUser(ctx);
    const own = await ctx.db.get(args.ownVariableId);
    const project = await ctx.db.get(args.projectId);
    if (
      !own ||
      own.deletedAt !== undefined ||
      own.projectId !== args.projectId ||
      !project ||
      project.deletedAt !== undefined ||
      isWorkspace(project)
    ) {
      throw new ConvexError("Variable not found");
    }
    const holder = await findSharedHolder(ctx.db, project.organizationId);
    const covered = new Set<string>();
    if (holder) {
      for (const row of await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_and_key", (q) =>
          q.eq("projectId", holder._id).eq("key", own.key)
        )
        .collect()) {
        if (row.deletedAt !== undefined) continue;
        if (!reaches(row.appliesTo, args.projectId)) continue;
        for (const env of row.environments) covered.add(env);
      }
    }
    const kept = own.environments.filter((env) => !covered.has(env));
    if (kept.length === own.environments.length) {
      throw new ConvexError(
        `No shared ${own.key} reaches this project, so there is nothing to go back to.`
      );
    }

    if (protectedEnvironmentsIn(project, own.environments).length > 0) {
      const requestId = await fileChangeRequest(
        ctx,
        {
          projectId: project._id,
          resourceType: "variable",
          kind: kept.length === 0 ? "delete" : "update",
          targetId: own._id,
          payload: JSON.stringify(
            kept.length === 0 ? {} : { environments: kept }
          ),
          label: own.key,
          reason: "Use the shared value",
          source: "web",
        },
        actor
      );
      return { requested: true, requestId };
    }

    if (kept.length === 0) {
      await removeCore(ctx, {
        variableId: args.ownVariableId,
        deletedBy: actor._id,
      });
      return { removed: true, kept };
    }
    await updateCore(ctx, {
      variableId: args.ownVariableId,
      environments: kept,
      updatedBy: actor._id,
      changeReason: "Uses the shared value in the other environments",
    });
    return { removed: false, kept };
  },
});

// ─── Internal: called by actions.ts after its vault work ───────────────────

export const _ensureHolder = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.id("projects"),
  handler: async (ctx, args): Promise<Id<"projects">> => {
    const actor = await requireAuthedUser(ctx);
    return (await getOrCreateSharedHolder(ctx, args.organizationId, actor._id))
      ._id;
  },
});

export const _create = internalMutation({
  args: {
    holderId: v.id("projects"),
    key: v.string(),
    vaultRef: v.string(),
    environments: v.array(v.string()),
    description: v.optional(v.string()),
    isSensitive: v.optional(v.boolean()),
    reach: reachValidator,
    trashIds: v.array(v.id("environmentVariables")),
  },
  returns: v.id("environmentVariables"),
  handler: async (ctx, args): Promise<Id<"environmentVariables">> => {
    const actor = await requireAuthedUser(ctx);
    const holder = await ctx.db.get(args.holderId);
    if (!holder || holder.deletedAt || !isSharedHolder(holder)) {
      throw new ConvexError(
        "Shared variables are not set up for this project."
      );
    }
    const appliesTo = appliesToOf(toReach(args.reach));
    const variableId = await createCore(ctx, {
      projectId: args.holderId,
      key: args.key,
      vaultRef: args.vaultRef,
      environments: args.environments,
      description: args.description,
      isSensitive: args.isSensitive,
      createdBy: actor._id,
      appliesTo,
    });
    await trashOwnCopies(ctx, {
      ids: args.trashIds,
      key: args.key,
      actorId: actor._id,
      shared: {
        organizationId: holder.organizationId,
        appliesTo,
        environments: args.environments,
      },
    });
    return variableId;
  },
});

/** The write behind shared.actions.update scope "all", after its vault work. */
export const _update = internalMutation({
  args: {
    variableId: v.id("environmentVariables"),
    vaultRef: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
    description: v.optional(v.string()),
    isSensitive: v.optional(v.boolean()),
    rotationFrequencyDays: v.optional(v.number()),
    reach: v.optional(reachValidator),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const actor = await requireAuthedUser(ctx);
    await loadShared(ctx, args.variableId);
    const { reach, ...fields } = args;
    await updateCore(ctx, {
      ...fields,
      reach: reach === undefined ? undefined : toReach(reach),
      updatedBy: actor._id,
    });
    return null;
  },
});

export const _makeShared = internalMutation({
  args: {
    holderId: v.id("projects"),
    variableId: v.id("environmentVariables"),
    key: v.string(),
    reach: reachValidator,
    trashIds: v.array(v.id("environmentVariables")),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const actor = await requireAuthedUser(ctx);
    return adoptIntoHolderCore(ctx, {
      holderId: args.holderId,
      survivorId: args.variableId,
      duplicateIds: args.trashIds,
      key: args.key,
      reach: toReach(args.reach),
      actorId: actor._id,
    });
  },
});

/**
 * Prune a project that moved to another organization from the old one's
 * shared rows, one page per run. Until it finishes the stale id is inert:
 * reach only counts projects of the holder's own organization.
 */
export const _pruneMovedProject = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    actorId: v.id("users"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const page = await pruneProjectFromSharedRowsPage(ctx, args);
    if (!page.done) {
      await ctx.scheduler.runAfter(
        0,
        internal.features.shared.mutations._pruneMovedProject,
        { ...args, cursor: page.cursor }
      );
    }
    return null;
  },
});
