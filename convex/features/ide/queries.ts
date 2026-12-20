import { query } from "../../_generated/server";
import { v } from "convex/values";
import { requireAuthedUser } from "../../lib/identity";
import { resolveProjectAccessContext } from "../variables/helpers";
import { resolveEffectiveVariables } from "../variables/resolve";
import { findSharedHolder } from "../../lib/projectKind";

/** Shared rows read for the change signal; matches the shared read cap. */
const SHARED_SIGNAL_CAP = 1000;

export const projectVersion = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const user = await requireAuthedUser(ctx);
    const resolved = await resolveProjectAccessContext(
      ctx,
      args.projectId,
      user._id
    );
    if (!resolved) return null;
    const { access } = resolved;
    if (
      !access.isOwner &&
      !access.assigned &&
      access.grantByVariable.size === 0
    ) {
      return null;
    }

    let latest = resolved.project.updatedAt;
    for (const row of await resolveEffectiveVariables(ctx, {
      projectId: args.projectId,
    })) {
      latest = Math.max(latest, row.updatedAt);
    }

    // A trashed shared row changes this project's pull too, and so does a
    // live one whose reach dropped this project (resolve no longer returns
    // it), so every live shared row's last write counts.
    const holder = await findSharedHolder(
      ctx.db,
      resolved.project.organizationId
    );
    if (holder) {
      for (const row of await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_deleted", (q) =>
          q.eq("projectId", holder._id).eq("deletedAt", undefined)
        )
        .take(SHARED_SIGNAL_CAP)) {
        latest = Math.max(latest, row.updatedAt);
      }
    }
    for (const projectId of holder
      ? [args.projectId, holder._id]
      : [args.projectId]) {
      const lastDeleted = await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_deleted", (q) =>
          q.eq("projectId", projectId).gt("deletedAt", 0)
        )
        .order("desc")
        .first();
      latest = Math.max(latest, lastDeleted?.updatedAt ?? 0);
    }

    for (const row of await ctx.db
      .query("projectFiles")
      .withIndex("by_project_deleted", (q) =>
        q.eq("projectId", args.projectId).eq("deletedAt", undefined)
      )
      .collect()) {
      latest = Math.max(latest, row.updatedAt);
    }
    const lastDeletedFile = await ctx.db
      .query("projectFiles")
      .withIndex("by_project_deleted", (q) =>
        q.eq("projectId", args.projectId).gt("deletedAt", 0)
      )
      .order("desc")
      .first();
    return Math.max(latest, lastDeletedFile?.updatedAt ?? 0);
  },
});
