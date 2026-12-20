import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  activeWorkspacesQuery,
  getOrCreateSharedHolder,
  isSharedHolder,
  reachedProjects,
} from "../../lib/projectKind";
import { cancelPendingRequest } from "../changeRequests/mutations";

/**
 * `consolidate-shared-variables`: folds PR #187's per-group workspaces into
 * the one holder per organization. Idempotent; run from the admin panel.
 *
 * Per organization: every row of every active workspace (active and trashed)
 * moves to the holder with `appliesTo` set to exactly the projects it reached
 * before (its own list cut to the group's members, or all the members). Two
 * moved rows claiming the same key and environment keep the most recently
 * updated one shared; the other turns into own values in the projects it
 * reached, which is what those projects pulled before. Memberships are
 * deleted, the emptied workspaces are soft-deleted, and the old
 * `settings.sharedVariables` switch is unset.
 *
 * Copying a value into a second project needs a fresh vault object, which
 * only an action can mint, so the action finishes those after each org.
 */

const ORG_PAGE = 50;

type Candidate = {
  _id: Id<"environmentVariables">;
  key: string;
  environments: string[];
  updatedAt: number;
};

/**
 * Most recently updated first; a row whose (key, environment) pairs collide
 * with one already kept loses. Pure so the rule is testable.
 */
export function pickSurvivors(candidates: readonly Candidate[]): {
  kept: Id<"environmentVariables">[];
  losers: Id<"environmentVariables">[];
} {
  const claimed = new Set<string>();
  const kept: Id<"environmentVariables">[] = [];
  const losers: Id<"environmentVariables">[] = [];
  for (const row of [...candidates].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const pairs = row.environments.map((env) => `${row.key}\u0000${env}`);
    if (pairs.some((pair) => claimed.has(pair))) {
      losers.push(row._id);
      continue;
    }
    for (const pair of pairs) claimed.add(pair);
    kept.push(row._id);
  }
  return { kept, losers };
}

export const _orgPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (
    ctx,
    args
  ): Promise<{
    ids: Id<"organizations">[];
    cursor: string;
    done: boolean;
  }> => {
    const page = await ctx.db
      .query("organizations")
      .paginate({ cursor: args.cursor, numItems: ORG_PAGE });
    return {
      ids: page.page.map((org) => org._id),
      cursor: page.continueCursor,
      done: page.isDone,
    };
  },
});

type Copy = {
  sourceVariableId: Id<"environmentVariables">;
  projectIds: Id<"projects">[];
};

export const _consolidateOrg = internalMutation({
  args: { organizationId: v.id("organizations") },
  handler: async (
    ctx,
    args
  ): Promise<{
    workspaces: number;
    moved: number;
    converted: number;
    trashed: number;
    copies: Copy[];
  }> => {
    const result = {
      workspaces: 0,
      moved: 0,
      converted: 0,
      trashed: 0,
      copies: [] as Copy[],
    };
    const org = await ctx.db.get(args.organizationId);
    if (!org) return result;
    if (org.settings?.sharedVariables !== undefined) {
      await ctx.db.patch(org._id, {
        settings: { ...org.settings, sharedVariables: undefined },
      });
    }

    const workspaces = (
      await activeWorkspacesQuery(ctx.db, org._id).collect()
    ).filter((workspace) => !isSharedHolder(workspace));
    if (workspaces.length === 0) return result;
    result.workspaces = workspaces.length;

    const holder = await getOrCreateSharedHolder(
      ctx,
      org._id,
      workspaces[0].createdBy
    );
    const now = Date.now();

    // What each row reached under the old resolver: a member project, and in
    // its own appliesTo list when it had one.
    const moving: {
      row: Doc<"environmentVariables">;
      reach: Id<"projects">[];
    }[] = [];
    for (const workspace of workspaces) {
      const memberships = await ctx.db
        .query("workspaceProjects")
        .withIndex("by_workspace", (q) => q.eq("workspaceId", workspace._id))
        .collect();
      const members = new Set(
        (
          await reachedProjects(
            ctx.db,
            org._id,
            memberships.map((m) => m.projectId)
          )
        ).map((p) => p._id)
      );
      const rows = await ctx.db
        .query("environmentVariables")
        .withIndex("by_project", (q) => q.eq("projectId", workspace._id))
        .collect();
      for (const row of rows) {
        moving.push({
          row,
          reach: (row.appliesTo ?? [...members]).filter((id) =>
            members.has(id)
          ),
        });
      }
    }

    const live = moving.filter(
      ({ row, reach }) => row.deletedAt === undefined && reach.length > 0
    );
    const alreadyShared = await ctx.db
      .query("environmentVariables")
      .withIndex("by_project_deleted", (q) =>
        q.eq("projectId", holder._id).eq("deletedAt", undefined)
      )
      .collect();
    const { losers } = pickSurvivors([
      ...alreadyShared,
      ...live.map(({ row }) => row),
    ]);
    const losing = new Set(losers);

    for (const { row, reach } of moving) {
      if (losing.has(row._id)) {
        // First reached project takes the row itself; the rest get copies.
        await ctx.db.patch(row._id, {
          projectId: reach[0],
          appliesTo: undefined,
        });
        if (reach.length > 1) {
          result.copies.push({
            sourceVariableId: row._id,
            projectIds: reach.slice(1),
          });
        }
        result.converted++;
        continue;
      }
      // A live row that reached nobody was invisible before; keep it that way.
      const unreachable = row.deletedAt === undefined && reach.length === 0;
      await ctx.db.patch(row._id, {
        projectId: holder._id,
        appliesTo: reach,
        ...(unreachable ? { deletedAt: now } : {}),
      });
      if (unreachable) result.trashed++;
      else result.moved++;
    }

    // A holder row that was already there and lost keeps its project list.
    for (const row of alreadyShared) {
      if (!losing.has(row._id)) continue;
      const reach = (await reachedProjects(ctx.db, org._id, row.appliesTo)).map(
        (p) => p._id
      );
      if (reach.length === 0) {
        await ctx.db.patch(row._id, { deletedAt: now });
        result.trashed++;
        continue;
      }
      await ctx.db.patch(row._id, {
        projectId: reach[0],
        appliesTo: undefined,
      });
      if (reach.length > 1) {
        result.copies.push({
          sourceVariableId: row._id,
          projectIds: reach.slice(1),
        });
      }
      result.converted++;
    }

    for (const workspace of workspaces) {
      for (const membership of await ctx.db
        .query("workspaceProjects")
        .withIndex("by_workspace", (q) => q.eq("workspaceId", workspace._id))
        .collect()) {
        await ctx.db.delete(membership._id);
      }
      // Pending proposals follow their rows to the holder. A pending share
      // describes a group that no longer exists, so it is canceled.
      for (const request of await ctx.db
        .query("changeRequests")
        .withIndex("by_project_status", (q) =>
          q.eq("projectId", workspace._id).eq("status", "pending")
        )
        .collect()) {
        if (request.kind === "share") {
          await cancelPendingRequest(
            ctx,
            request,
            undefined,
            "shared variables were consolidated"
          );
        } else {
          await ctx.db.patch(request._id, { projectId: holder._id });
        }
      }
      await ctx.db.patch(workspace._id, {
        deletedAt: now,
        updatedAt: now,
        protection: undefined,
        deletionStage: "variables",
        deletionCursor: undefined,
        deletionLeaseUntil: undefined,
        deletionAttempts: 0,
        deletionStartedBy: workspace.createdBy,
      });
      await ctx.scheduler.runAfter(
        0,
        internal.features.projects.deletion.processDeletion,
        { projectId: workspace._id }
      );
    }
    return result;
  },
});

/** One own copy of a converted row, with a vault object of its own. */
export const _insertCopy = internalMutation({
  args: {
    sourceVariableId: v.id("environmentVariables"),
    projectId: v.id("projects"),
    vaultRef: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const source = await ctx.db.get(args.sourceVariableId);
    if (!source) return false;
    const now = Date.now();
    const variableId = await ctx.db.insert("environmentVariables", {
      key: source.key,
      vaultRef: args.vaultRef,
      description: source.description,
      environments: source.environments,
      projectId: args.projectId,
      isSensitive: source.isSensitive,
      createdBy: source.createdBy,
      lastModifiedBy: source.lastModifiedBy,
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...(source.deletedAt !== undefined
        ? { deletedAt: source.deletedAt }
        : {}),
      ...(source.tagIds ? { tagIds: source.tagIds } : {}),
    });
    await ctx.db.insert("variableVersions", {
      variableId,
      version: 1,
      vaultRef: args.vaultRef,
      description: source.description,
      environments: source.environments,
      changedBy: source.lastModifiedBy,
      changeReason: "Copied when shared variables were consolidated",
      createdAt: now,
    });
    return true;
  },
});

export const run = internalAction({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const page = await ctx.runQuery(
      internal.features.shared.consolidate._orgPage,
      { cursor: args.cursor }
    );
    for (const organizationId of page.ids) {
      const result = await ctx.runMutation(
        internal.features.shared.consolidate._consolidateOrg,
        { organizationId }
      );
      let copied = 0;
      const failed: string[] = [];
      for (const copy of result.copies) {
        const source = await ctx.runQuery(
          internal.features.shared.consolidate._copySource,
          { variableId: copy.sourceVariableId }
        );
        if (!source) continue;
        const value = await ctx
          .runAction(internal.features.vault.vault.readSecret, {
            vaultRef: source.vaultRef,
          })
          .catch(() => null);
        for (const projectId of copy.projectIds) {
          if (value === null) {
            failed.push(`${source.key}@${projectId}`);
            continue;
          }
          try {
            const vault = await ctx.runAction(
              internal.features.vault.vault.createSecret,
              {
                name: source.key,
                value,
                organizationId,
                projectId,
              }
            );
            await ctx.runMutation(
              internal.features.shared.consolidate._insertCopy,
              {
                sourceVariableId: copy.sourceVariableId,
                projectId,
                vaultRef: vault.id,
              }
            );
            copied++;
          } catch {
            failed.push(`${source.key}@${projectId}`);
          }
        }
      }
      if (result.workspaces > 0) {
        console.log(
          `[consolidate-shared-variables] org ${organizationId}: ${result.workspaces} workspace(s), ${result.moved} moved, ${result.converted} converted to own values, ${copied} copied, ${result.trashed} trashed`
        );
      }
      if (failed.length > 0) {
        console.error(
          `[consolidate-shared-variables] org ${organizationId}: could not copy ${failed.join(", ")}. Re-create these own values by hand.`
        );
      }
    }
    if (!page.done) {
      await ctx.scheduler.runAfter(
        0,
        internal.features.shared.consolidate.run,
        { cursor: page.cursor }
      );
    }
    return null;
  },
});

export const _copySource = internalQuery({
  args: { variableId: v.id("environmentVariables") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.variableId);
    return row ? { key: row.key, vaultRef: row.vaultRef } : null;
  },
});
