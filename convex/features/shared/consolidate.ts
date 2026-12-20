import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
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
import { findEnvironmentConflicts } from "../variables/helpers";

/**
 * `consolidate-shared-variables`: folds PR #187's per-group workspaces into
 * the one holder per organization. Idempotent; run from the admin panel.
 *
 * Per organization: every row of every active workspace (active and trashed)
 * moves to the holder with `appliesTo` set to exactly the projects it reached
 * before (its own list cut to the group's members, or all the members). Two
 * moved rows claiming the same key and environment keep the most recently
 * updated one shared; the other turns into own values only in the projects
 * (and environments) the newer row does not reach, where it is still what
 * those projects pulled before. Memberships are
 * deleted, the emptied workspaces are soft-deleted, and the old
 * `settings.sharedVariables` switch is unset.
 *
 * A converted row never lands on top of an own row the receiving project
 * already has: it keeps only the environments that project does not cover,
 * and skips the project when none are left.
 *
 * Copying a value into a second project needs a fresh vault object, which
 * only an action can mint. The copies still owed are recorded in
 * adminSettings (one row per org) before the groups go away, and every run
 * retries what is left there, so a failed copy is never lost.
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

/** A row that stays shared after a fold, with the projects it reaches. */
export type FoldWinner = {
  key: string;
  environments: readonly string[];
  reach: readonly Id<"projects">[] | "all";
};

/**
 * The environments a losing row still owes one project: its own minus those
 * a kept shared row of the same key covers there. Where the newer value
 * reaches, it applies as shared; turning the older one into an own value
 * there would make it win (own beats shared), the opposite of the rule.
 * Pure so the rule is testable.
 */
export function environmentsLeftForLoser(
  loser: { key: string; environments: readonly string[] },
  projectId: Id<"projects">,
  winners: readonly FoldWinner[]
): string[] {
  const covered = new Set<string>();
  for (const winner of winners) {
    if (winner.key !== loser.key) continue;
    if (winner.reach !== "all" && !winner.reach.includes(projectId)) continue;
    for (const env of winner.environments) covered.add(env);
  }
  return loser.environments.filter((env) => !covered.has(env));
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

type PendingCopy = {
  sourceVariableId: Id<"environmentVariables">;
  projectId: Id<"projects">;
  environments: string[];
};

/** adminSettings key prefix for the copies an organization is still owed. */
export const SHARED_COPIES_KEY_PREFIX = "sharedConsolidationCopies:";

function pendingKey(organizationId: Id<"organizations">): string {
  return `${SHARED_COPIES_KEY_PREFIX}${organizationId}`;
}

async function readPending(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<{ id: Id<"adminSettings"> | null; copies: PendingCopy[] }> {
  const row = await ctx.db
    .query("adminSettings")
    .withIndex("by_key", (q) => q.eq("key", pendingKey(organizationId)))
    .first();
  return {
    id: row?._id ?? null,
    copies: row ? (JSON.parse(row.value) as PendingCopy[]) : [],
  };
}

async function writePending(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  copies: PendingCopy[]
): Promise<void> {
  const { id } = await readPending(ctx, organizationId);
  if (copies.length === 0) {
    if (id) await ctx.db.delete(id);
    return;
  }
  const value = JSON.stringify(copies);
  if (id) await ctx.db.patch(id, { value, updatedAt: Date.now() });
  else {
    await ctx.db.insert("adminSettings", {
      key: pendingKey(organizationId),
      value,
      updatedAt: Date.now(),
    });
  }
}

/** The environments of `environments` the project does not already own. */
async function freeEnvironments(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  key: string,
  environments: string[]
): Promise<string[]> {
  const conflicts = await findEnvironmentConflicts(ctx, {
    projectId,
    key,
    environments,
  });
  const taken = new Set(conflicts.flatMap((conflict) => conflict.environments));
  return environments.filter((env) => !taken.has(env));
}

/**
 * Pending proposals against a row that left the holder or a group: they
 * follow it to its one own project, or are canceled when it went to the
 * trash or was split across several projects (a proposal cannot describe
 * every copy).
 */
async function followRequests(
  ctx: MutationCtx,
  variableId: Id<"environmentVariables">,
  projectId: Id<"projects"> | "cancel"
): Promise<void> {
  const requests = await ctx.db
    .query("changeRequests")
    .withIndex("by_target_status", (q) =>
      q.eq("targetId", variableId).eq("status", "pending")
    )
    .collect();
  for (const request of requests) {
    if (request.resourceType !== "variable") continue;
    if (projectId === "cancel" || request.kind === "share") {
      await cancelPendingRequest(
        ctx,
        request,
        undefined,
        "shared variables were consolidated"
      );
    } else {
      await ctx.db.patch(request._id, { projectId });
    }
  }
}

/**
 * Folds ONE legacy group per call, so a large organization never needs one
 * oversized transaction; the action calls again while `more` is true. Each
 * call weighs the group's rows against what the holder already carries
 * (rows folded by earlier calls included), so the newest row still wins.
 */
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
    skipped: string[];
    more: boolean;
  }> => {
    const result = {
      workspaces: 0,
      moved: 0,
      converted: 0,
      trashed: 0,
      skipped: [] as string[],
      more: false,
    };
    const org = await ctx.db.get(args.organizationId);
    if (!org) return result;
    if (org.settings?.sharedVariables !== undefined) {
      await ctx.db.patch(org._id, {
        settings: { ...org.settings, sharedVariables: undefined },
      });
    }

    const legacy = (
      await activeWorkspacesQuery(ctx.db, org._id).collect()
    ).filter((workspace) => !isSharedHolder(workspace));
    const workspace = legacy[0];
    if (!workspace) return result;
    result.workspaces = 1;
    result.more = legacy.length > 1;

    const holder = await getOrCreateSharedHolder(
      ctx,
      org._id,
      workspace.createdBy
    );
    const now = Date.now();
    const pending = (await readPending(ctx, org._id)).copies;
    // Rows keep their own updatedAt: it is what pickSurvivors orders on, and
    // a row folded by an earlier call must not look newer than a legacy row
    // still waiting in a later group. Clients learn about the change from
    // the projects instead, which are all marked changed at the end.
    const touched = new Set<Id<"projects">>();

    // A losing row becomes own values in the projects it reached, but only
    // for environments the row it lost to does not cover there (filled in
    // once survivors are known). The first project that can take it gets the
    // row itself, the rest are owed copies. Environments a project already
    // owns stay its own.
    const winners: FoldWinner[] = [];
    const convertToOwn = async (
      row: Doc<"environmentVariables">,
      reach: Id<"projects">[]
    ) => {
      const receivers: { projectId: Id<"projects">; environments: string[] }[] =
        [];
      for (const projectId of reach) {
        const owed = environmentsLeftForLoser(row, projectId, winners);
        if (owed.length === 0) continue;
        const environments = await freeEnvironments(
          ctx,
          projectId,
          row.key,
          owed
        );
        if (environments.length > 0)
          receivers.push({ projectId, environments });
        if (environments.length < owed.length) {
          result.skipped.push(`${row.key}@${projectId}`);
        }
      }
      for (const projectId of reach) touched.add(projectId);
      if (receivers.length === 0) {
        await ctx.db.patch(row._id, { deletedAt: row.deletedAt ?? now });
        await followRequests(ctx, row._id, "cancel");
        result.trashed++;
        return;
      }
      const [first, ...rest] = receivers;
      await ctx.db.patch(row._id, {
        projectId: first.projectId,
        environments: first.environments,
        appliesTo: undefined,
      });
      await followRequests(
        ctx,
        row._id,
        rest.length > 0 ? "cancel" : first.projectId
      );
      for (const receiver of rest) {
        pending.push({ sourceVariableId: row._id, ...receiver });
      }
      result.converted++;
    };

    // What each row reached under the old resolver: a member project, and in
    // its own appliesTo list when it had one.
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
    const moving = (
      await ctx.db
        .query("environmentVariables")
        .withIndex("by_project", (q) => q.eq("projectId", workspace._id))
        .collect()
    ).map((row) => ({
      row,
      reach: (row.appliesTo ?? [...members]).filter((id) => members.has(id)),
    }));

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
    for (const row of alreadyShared) {
      if (losing.has(row._id)) continue;
      winners.push({
        key: row.key,
        environments: row.environments,
        reach: row.appliesTo ?? "all",
      });
    }
    for (const { row, reach } of live) {
      if (losing.has(row._id)) continue;
      winners.push({ key: row.key, environments: row.environments, reach });
    }

    for (const { row, reach } of moving) {
      if (losing.has(row._id)) {
        await convertToOwn(row, reach);
        continue;
      }
      // A row that reached nobody was invisible before; it stays in the
      // trash (or goes there) so it never comes back reaching no project.
      const unreachable = reach.length === 0;
      for (const projectId of reach) touched.add(projectId);
      await ctx.db.patch(row._id, {
        projectId: holder._id,
        appliesTo: reach,
        deletedAt: unreachable ? (row.deletedAt ?? now) : row.deletedAt,
      });
      if (unreachable && row.deletedAt === undefined) result.trashed++;
      else result.moved++;
    }

    // A holder row that was already there and lost keeps its project list.
    for (const row of alreadyShared) {
      if (!losing.has(row._id)) continue;
      await convertToOwn(
        row,
        (await reachedProjects(ctx.db, org._id, row.appliesTo)).map(
          (p) => p._id
        )
      );
    }

    // Recorded before the group goes away, so a failed copy stays retryable.
    await writePending(ctx, org._id, pending);

    // The change signal clients (the IDE poll among them) compare against.
    for (const projectId of touched) {
      await ctx.db.patch(projectId, { updatedAt: now });
    }

    for (const membership of memberships) {
      await ctx.db.delete(membership._id);
    }
    // Pending proposals follow their row to wherever it lives now. A share
    // or create described a group that no longer exists (a create filed on
    // the holder would reach every project), so those are canceled.
    for (const request of await ctx.db
      .query("changeRequests")
      .withIndex("by_project_status", (q) =>
        q.eq("projectId", workspace._id).eq("status", "pending")
      )
      .collect()) {
      const targetId =
        request.targetId !== undefined
          ? ctx.db.normalizeId("environmentVariables", request.targetId)
          : null;
      const target = targetId ? await ctx.db.get(targetId) : null;
      if (
        request.kind === "share" ||
        request.kind === "create" ||
        !target ||
        target.projectId === workspace._id
      ) {
        await cancelPendingRequest(
          ctx,
          request,
          undefined,
          "shared variables were consolidated"
        );
      } else {
        await ctx.db.patch(request._id, { projectId: target.projectId });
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
    return result;
  },
});

/** Membership edges deleted per sweep run. */
const EDGE_SWEEP_BATCH = 200;

/**
 * Last step: delete every membership edge still left. After every org's
 * groups were folded, what remains belongs to groups already in the trash
 * (or gone) before the migration, whose values their deletion worker owns.
 * Nothing writes this table any more, so it ends empty and droppable.
 */
export const _sweepLegacyEdges = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const edges = await ctx.db
      .query("workspaceProjects")
      .take(EDGE_SWEEP_BATCH);
    for (const edge of edges) await ctx.db.delete(edge._id);
    if (edges.length === EDGE_SWEEP_BATCH) {
      await ctx.scheduler.runAfter(
        0,
        internal.features.shared.consolidate._sweepLegacyEdges,
        {}
      );
    }
    return null;
  },
});

export const _pendingCopies = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, args) => {
    const { copies } = await readPending(ctx, args.organizationId);
    const out = [];
    for (const copy of copies) {
      const source = await ctx.db.get(copy.sourceVariableId);
      out.push({
        ...copy,
        source: source ? { key: source.key, vaultRef: source.vaultRef } : null,
      });
    }
    return out;
  },
});

async function settlePending(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  sourceVariableId: Id<"environmentVariables">,
  projectId: Id<"projects">
): Promise<void> {
  const { copies } = await readPending(ctx, organizationId);
  await writePending(
    ctx,
    organizationId,
    copies.filter(
      (copy) =>
        copy.sourceVariableId !== sourceVariableId ||
        copy.projectId !== projectId
    )
  );
}

export const _dropPending = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    sourceVariableId: v.id("environmentVariables"),
    projectId: v.id("projects"),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await settlePending(
      ctx,
      args.organizationId,
      args.sourceVariableId,
      args.projectId
    );
    return null;
  },
});

/**
 * One owed copy, with a vault object of its own. Settles the pending entry
 * either way: "inserted", or "skipped" when the source is gone, the project
 * left, or it now owns every environment itself (the caller then deletes the
 * minted secret).
 */
export const _insertCopy = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    sourceVariableId: v.id("environmentVariables"),
    projectId: v.id("projects"),
    environments: v.array(v.string()),
    vaultRef: v.string(),
  },
  returns: v.union(v.literal("inserted"), v.literal("skipped")),
  handler: async (ctx, args): Promise<"inserted" | "skipped"> => {
    await settlePending(
      ctx,
      args.organizationId,
      args.sourceVariableId,
      args.projectId
    );

    const source = await ctx.db.get(args.sourceVariableId);
    const project = await ctx.db.get(args.projectId);
    if (
      !source ||
      !project ||
      project.deletedAt !== undefined ||
      project.organizationId !== args.organizationId
    ) {
      return "skipped";
    }
    const environments = await freeEnvironments(
      ctx,
      args.projectId,
      source.key,
      args.environments
    );
    if (environments.length === 0) return "skipped";

    const now = Date.now();
    const variableId = await ctx.db.insert("environmentVariables", {
      key: source.key,
      vaultRef: args.vaultRef,
      description: source.description,
      environments,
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
      // Rotation follows the value, so each copy keeps expiring on schedule.
      rotationFrequencyDays: source.rotationFrequencyDays,
      expiresAt: source.expiresAt,
      lastRotatedAt: source.lastRotatedAt,
      rotationStatus: source.rotationStatus,
      lastReminderSentAt: source.lastReminderSentAt,
    });
    await ctx.db.insert("variableVersions", {
      variableId,
      version: 1,
      vaultRef: args.vaultRef,
      description: source.description,
      environments,
      changedBy: source.lastModifiedBy,
      changeReason: "Copied when shared variables were consolidated",
      createdAt: now,
    });
    // The project's change signal, as for the rows the fold converted.
    await ctx.db.patch(args.projectId, { updatedAt: now });
    return "inserted";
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
      // One group per mutation; the org is done when none is left.
      const result = {
        workspaces: 0,
        moved: 0,
        converted: 0,
        trashed: 0,
        skipped: [] as string[],
      };
      for (let more = true; more;) {
        const step = await ctx.runMutation(
          internal.features.shared.consolidate._consolidateOrg,
          { organizationId }
        );
        result.workspaces += step.workspaces;
        result.moved += step.moved;
        result.converted += step.converted;
        result.trashed += step.trashed;
        result.skipped.push(...step.skipped);
        more = step.more;
      }
      const owed = await ctx.runQuery(
        internal.features.shared.consolidate._pendingCopies,
        { organizationId }
      );
      let copied = 0;
      const failed: string[] = [];
      const skipped = [...result.skipped];
      const values = new Map<string, string | null>();
      for (const copy of owed) {
        const label = `${copy.source?.key ?? copy.sourceVariableId}@${copy.projectId}`;
        if (!copy.source) {
          // The converted row is gone: nothing left to copy.
          await ctx.runMutation(
            internal.features.shared.consolidate._dropPending,
            {
              organizationId,
              sourceVariableId: copy.sourceVariableId,
              projectId: copy.projectId,
            }
          );
          skipped.push(label);
          continue;
        }
        const vaultRef = copy.source.vaultRef;
        if (!values.has(vaultRef)) {
          values.set(
            vaultRef,
            await ctx
              .runAction(internal.features.vault.vault.readSecret, { vaultRef })
              .catch(() => null)
          );
        }
        const value = values.get(vaultRef);
        if (value === null || value === undefined) {
          failed.push(label);
          continue;
        }
        let minted: string | null = null;
        try {
          minted = (
            await ctx.runAction(internal.features.vault.vault.createSecret, {
              name: copy.source.key,
              value,
              organizationId,
              projectId: copy.projectId,
            })
          ).id;
          const outcome = await ctx.runMutation(
            internal.features.shared.consolidate._insertCopy,
            {
              organizationId,
              sourceVariableId: copy.sourceVariableId,
              projectId: copy.projectId,
              environments: copy.environments,
              vaultRef: minted,
            }
          );
          if (outcome === "inserted") {
            copied++;
            continue;
          }
          skipped.push(label);
        } catch {
          // Still pending: the next run of the migration retries it.
          failed.push(label);
        }
        if (minted !== null) {
          await ctx
            .runAction(internal.features.vault.vault.deleteSecret, {
              vaultRef: minted,
            })
            .catch(() => {});
        }
      }
      if (result.workspaces > 0 || owed.length > 0) {
        console.log(
          `[consolidate-shared-variables] org ${organizationId}: ${result.workspaces} workspace(s), ${result.moved} moved, ${result.converted} converted to own values, ${copied} copied, ${result.trashed} trashed`
        );
      }
      if (skipped.length > 0) {
        console.log(
          `[consolidate-shared-variables] org ${organizationId}: kept the project's own value for ${skipped.join(", ")}`
        );
      }
      if (failed.length > 0) {
        console.error(
          `[consolidate-shared-variables] org ${organizationId}: could not copy ${failed.join(", ")}. Run the migration again to retry.`
        );
      }
    }
    if (!page.done) {
      await ctx.scheduler.runAfter(
        0,
        internal.features.shared.consolidate.run,
        { cursor: page.cursor }
      );
    } else {
      await ctx.runMutation(
        internal.features.shared.consolidate._sweepLegacyEdges,
        {}
      );
    }
    return null;
  },
});
