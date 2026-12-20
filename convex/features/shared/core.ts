import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { assertProjectCapability, assertRowCapability } from "../../lib/authz";
import { auditSharedWrite, createAuditLog } from "../../lib/audit";
import {
  appliesToOf,
  isSharedHolder,
  isWorkspace,
  type Reach,
} from "../../lib/projectKind";
import { assertProtectedWrite } from "../../lib/protection";
import { revokeSharesForResource } from "../sharing/helpers";
import { cancelPendingForTarget } from "../changeRequests/mutations";
import {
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
 */
export async function trashOwnCopies(
  ctx: MutationCtx,
  args: {
    ids: readonly Id<"environmentVariables">[];
    key: string;
    actorId: Id<"users">;
  }
): Promise<void> {
  const now = Date.now();
  for (const id of args.ids) {
    const row = await ctx.db.get(id);
    if (!row || row.deletedAt !== undefined) continue;
    const project = await ctx.db.get(row.projectId);
    if (!project || isWorkspace(project) || row.key !== args.key) {
      throw new ConvexError(`"${args.key}" changed while sharing. Try again.`);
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

    await ctx.db.patch(id, { deletedAt: now, updatedAt: now });
    const grants = await ctx.db
      .query("variablePermissions")
      .withIndex("by_variable", (q) => q.eq("variableId", id))
      .collect();
    for (const grant of grants) {
      if (!grant.isActive) continue;
      await ctx.db.patch(grant._id, {
        isActive: false,
        revokedAt: now,
        revokedBy: args.actorId,
      });
    }
    await revokeSharesForResource(ctx, {
      resourceType: "variable",
      variableId: id,
      actorId: args.actorId,
    });
    await cancelPendingForTarget(ctx, id, args.actorId, "replaced by shared");
    await createAuditLog(ctx, {
      organizationId: project.organizationId,
      projectId: project._id,
      variableId: id,
      userId: args.actorId,
      action: "variable.deleted",
      details: {
        key: row.key,
        environments: row.environments,
        replacedByShared: true,
      },
      involvesSensitiveData: row.isSensitive,
      resourceType: "variable",
    });
  }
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
    isWorkspace(source) ||
    source.organizationId !== holder.organizationId
  ) {
    throw new ConvexError(`"${args.key}" is no longer available to share.`);
  }

  const appliesTo = appliesToOf(args.reach);
  if (appliesTo !== undefined && !appliesTo.includes(source._id)) {
    throw new ConvexError(
      `"${source.name}" must stay in the list: the value it has today is the one being shared.`
    );
  }
  await assertRowCapability(
    ctx,
    args.actorId,
    holder,
    appliesTo,
    "project.variables.update"
  );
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

  await trashOwnCopies(ctx, {
    ids: args.duplicateIds.filter((id) => id !== args.survivorId),
    key: args.key,
    actorId: args.actorId,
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
