import { v, ConvexError, type Infer } from "convex/values";
import { action, type ActionCtx } from "../../_generated/server";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { computeValueHash } from "../vault/hashes";
import { assertUnchangedSince, staleEditMessage } from "../variables/helpers";
import {
  reachValidator,
  replaceableEnvironments,
  toReach,
  type Clash,
  type SharePlan,
  type SharedRowForProject,
} from "./queries";

/**
 * Shared-variable writes that touch the vault. Values travel in, never out:
 * same/different verdicts are computed here from keyed hashes (or, for rows
 * written before hashes existed, by reading the vault server side).
 *
 * Order in every write: all checks (`_plan`), then the vault write, then the
 * mutation that re-checks and persists. A failure after the vault write
 * deletes the new secret, so a refused write never orphans one.
 */

type Verdict = "same" | "different";

const writeResult = v.union(
  v.object({ variableId: v.id("environmentVariables") }),
  v.object({ requested: v.literal(true), requestId: v.id("changeRequests") })
);
type WriteResult =
  | { variableId: Id<"environmentVariables"> }
  | { requested: true; requestId: Id<"changeRequests"> };

/** Plaintext equality for one stored value, by hash when both sides have one. */
async function sameValue(
  ctx: Pick<ActionCtx, "runAction">,
  source: { hash: string | null; read: () => Promise<string | null> },
  stored: { vaultRef: string; hash: string | null }
): Promise<boolean> {
  if (source.hash !== null && stored.hash !== null) {
    return source.hash === stored.hash;
  }
  const [mine, theirs] = await Promise.all([
    source.read(),
    ctx
      .runAction(internal.features.vault.vault.readSecret, {
        vaultRef: stored.vaultRef,
      })
      .catch(() => null),
  ]);
  return mine !== null && theirs !== null && mine === theirs;
}

/**
 * "same" only when the own row covers nothing the shared row does not and
 * holds the same value. Anything else is "different" and stays an own value
 * unless the caller chose to replace it. A row the caller cannot read is
 * "different" without being looked at.
 */
export async function verdicts(
  ctx: Pick<ActionCtx, "runAction">,
  plan: SharePlan,
  value: string | undefined
): Promise<Map<Id<"environmentVariables">, Verdict>> {
  const hash =
    value !== undefined
      ? await computeValueHash(plan.organizationId, value)
      : (plan.source?.hash ?? null);
  let cached: Promise<string | null> | undefined;
  const read = () =>
    (cached ??=
      value !== undefined
        ? Promise.resolve(value)
        : plan.source
          ? ctx
              .runAction(internal.features.vault.vault.readSecret, {
                vaultRef: plan.source.vaultRef,
              })
              .catch(() => null)
          : Promise.resolve(null));

  const out = new Map<Id<"environmentVariables">, Verdict>();
  for (const clash of plan.clashes) {
    const same =
      clash.value !== null &&
      replaceableEnvironments(clash, plan.environments) &&
      (value !== undefined || plan.source !== null) &&
      (await sameValue(ctx, { hash, read }, clash.value));
    out.set(clash.variableId, same ? "same" : "different");
  }
  return out;
}

/**
 * The own copies a shared write replaces: same-value copies, and different
 * ones only when the request names their project in `replaceTheirs`. Every
 * other different value stays that project's own, so a request sent before
 * the client saw a clash can never overwrite it. Never replaced: a copy that
 * also covers environments outside the shared row, one the caller cannot
 * read, or one the caller cannot delete (a same-value copy then simply
 * stays; `_plan` refuses a named one before any verdict).
 */
export function copiesToTrash(
  plan: Pick<SharePlan, "clashes" | "environments">,
  byVariable: Map<Id<"environmentVariables">, Verdict>,
  replaceTheirs: readonly Id<"projects">[]
): Id<"environmentVariables">[] {
  return plan.clashes
    .filter(
      (clash) =>
        clash.value !== null &&
        clash.canDelete &&
        replaceableEnvironments(clash, plan.environments)
    )
    .filter(
      (clash) =>
        byVariable.get(clash.variableId) === "same" ||
        replaceTheirs.includes(clash.projectId)
    )
    .map((clash) => clash.variableId);
}

/**
 * The copies to replace, each with the last write the plan saw, so the
 * mutation can refuse when one was edited in between.
 */
function plannedCopies(
  plan: Pick<SharePlan, "clashes">,
  ids: readonly Id<"environmentVariables">[]
): { id: Id<"environmentVariables">; updatedAt: number }[] {
  return plan.clashes
    .filter((clash) => ids.includes(clash.variableId))
    .map((clash) => ({ id: clash.variableId, updatedAt: clash.updatedAt }));
}

/**
 * Projects that already hold their own value for this key in these
 * environments, with whether it matches. Pass the typed `value` for a new
 * shared variable, or `variableId` when making an existing one shared.
 */
export const checkClashes = action({
  args: {
    projectId: v.id("projects"),
    key: v.string(),
    environments: v.array(v.string()),
    reach: reachValidator,
    value: v.optional(v.string()),
    variableId: v.optional(v.id("environmentVariables")),
  },
  returns: v.array(
    v.object({
      projectId: v.id("projects"),
      name: v.string(),
      verdict: v.union(v.literal("same"), v.literal("different")),
      canReplace: v.boolean(),
    })
  ),
  handler: async (ctx, args): Promise<ClashLine[]> => {
    const plan: SharePlan = await ctx.runQuery(
      internal.features.shared.queries._plan,
      {
        mode: "check",
        projectId: args.projectId,
        key: args.key,
        environments: args.environments,
        reach: args.reach,
        variableId: args.variableId,
      }
    );
    return clashLines(plan, await verdicts(ctx, plan, args.value));
  },
});

type ClashLine = {
  projectId: Id<"projects">;
  name: string;
  verdict: Verdict;
  canReplace: boolean;
};

/**
 * One preview line per project. "different" wins when a project holds
 * several rows. `canReplace` says whether a write naming the project in
 * replaceTheirs would go through: the same rule copiesToTrash and the
 * plan's preflight apply (readable, deletable by the caller, inside the
 * shared environments), decided from permissions only, never from values.
 */
export function clashLines(
  plan: Pick<SharePlan, "clashes" | "environments">,
  byVariable: Map<Id<"environmentVariables">, Verdict>
): ClashLine[] {
  const byProject = new Map<Id<"projects">, ClashLine>();
  for (const clash of plan.clashes) {
    const verdict = byVariable.get(clash.variableId) ?? "different";
    const replaceable =
      clash.value !== null &&
      clash.canDelete &&
      replaceableEnvironments(clash, plan.environments);
    const seen = byProject.get(clash.projectId);
    byProject.set(clash.projectId, {
      projectId: clash.projectId,
      name: clash.name,
      verdict: seen?.verdict === "different" ? "different" : verdict,
      canReplace: (seen?.canReplace ?? true) && replaceable,
    });
  }
  return [...byProject.values()];
}

/** Create a variable shared by several projects (or all of them). */
export const create = action({
  args: {
    projectId: v.id("projects"),
    key: v.string(),
    value: v.string(),
    environments: v.array(v.string()),
    description: v.optional(v.string()),
    isSensitive: v.optional(v.boolean()),
    reach: reachValidator,
    replaceTheirs: v.array(v.id("projects")),
  },
  returns: writeResult,
  handler: async (ctx, args): Promise<WriteResult> => {
    const plan: SharePlan = await ctx.runQuery(
      internal.features.shared.queries._plan,
      {
        mode: "create",
        projectId: args.projectId,
        key: args.key,
        environments: args.environments,
        description: args.description,
        reach: args.reach,
        replaceTheirs: args.replaceTheirs,
      }
    );
    const trashIds = copiesToTrash(
      plan,
      await verdicts(ctx, plan, args.value),
      args.replaceTheirs
    );
    const trash = plannedCopies(plan, trashIds);
    const holderId: Id<"projects"> = await ctx.runMutation(
      internal.features.shared.mutations._ensureHolder,
      { organizationId: plan.organizationId }
    );

    const vault = await ctx.runAction(
      internal.features.vault.vault.createSecret,
      {
        name: args.key,
        value: args.value,
        organizationId: plan.organizationId,
        projectId: holderId,
      }
    );
    const dropSecret = () =>
      ctx
        .runAction(internal.features.vault.vault.deleteSecret, {
          vaultRef: vault.id,
        })
        .catch(() => {});

    try {
      if (plan.protectedEnvironments.length > 0) {
        const requestId: Id<"changeRequests"> = await ctx.runMutation(
          internal.features.changeRequests.mutations.createStaged,
          {
            projectId: holderId,
            resourceType: "variable",
            kind: "create",
            environments: args.environments,
            payload: JSON.stringify({
              key: args.key,
              description: args.description,
              environments: args.environments,
              isSensitive: args.isSensitive ?? false,
              reach: toReach(args.reach),
              // With the write time the plan saw, so approval keeps any
              // copy written after this check.
              duplicates: trash,
            }),
            vaultRef: vault.id,
            label: args.key,
            source: "web",
          }
        );
        return { requested: true, requestId };
      }
      const variableId: Id<"environmentVariables"> = await ctx.runMutation(
        internal.features.shared.mutations._create,
        {
          holderId,
          key: args.key,
          vaultRef: vault.id,
          environments: args.environments,
          description: args.description,
          isSensitive: args.isSensitive,
          reach: args.reach,
          trash,
        }
      );
      return { variableId };
    } catch (error) {
      await dropSecret();
      throw error;
    }
  },
});

/**
 * Turn an existing own variable into a shared one. The row itself moves, so
 * its value, history and grants come with it.
 */
export const makeShared = action({
  args: {
    variableId: v.id("environmentVariables"),
    reach: reachValidator,
    replaceTheirs: v.array(v.id("projects")),
    /** The source row's version the drawer opened; a newer one refuses. */
    expectedVersion: v.optional(v.number()),
  },
  returns: writeResult,
  handler: async (ctx, args): Promise<WriteResult> => {
    const plan: SharePlan = await ctx.runQuery(
      internal.features.shared.queries._plan,
      {
        mode: "share",
        variableId: args.variableId,
        reach: args.reach,
        replaceTheirs: args.replaceTheirs,
        expectedVersion: args.expectedVersion,
      }
    );
    const trashIds = copiesToTrash(
      plan,
      await verdicts(ctx, plan, undefined),
      args.replaceTheirs
    );
    const trash = plannedCopies(plan, trashIds);
    const holderId: Id<"projects"> = await ctx.runMutation(
      internal.features.shared.mutations._ensureHolder,
      { organizationId: plan.organizationId }
    );

    if (plan.protectedEnvironments.length > 0) {
      const requestId: Id<"changeRequests"> = await ctx.runMutation(
        internal.features.changeRequests.mutations.createStaged,
        {
          projectId: holderId,
          resourceType: "variable",
          kind: "share",
          targetId: args.variableId,
          environments: plan.environments,
          payload: JSON.stringify({
            key: plan.key,
            environments: plan.environments,
            reach: toReach(args.reach),
            duplicates: trash,
          }),
          label: plan.key,
          source: "web",
          expectedVersion: args.expectedVersion,
        }
      );
      return { requested: true, requestId };
    }
    await ctx.runMutation(internal.features.shared.mutations._makeShared, {
      holderId,
      variableId: args.variableId,
      key: plan.key,
      reach: args.reach,
      trash,
      expectedVersion: args.expectedVersion,
    });
    return { variableId: args.variableId };
  },
});

/**
 * Scope "all": one write to the shared row covering value, environments,
 * description, sensitivity, rotation AND reach. When any project it reaches
 * before or after protects a touched environment, all of it becomes ONE
 * change request (a second request for the reach alone would be deduped
 * against the first and lost). Checks run in the mutation; a refused write
 * deletes the secret minted for it.
 */
async function updateShared(
  ctx: ActionCtx,
  row: SharedRowForProject,
  args: {
    variableId: Id<"environmentVariables">;
    value?: string;
    environments?: string[];
    description?: string;
    isSensitive?: boolean;
    reach?: Infer<typeof reachValidator>;
    expectedVersion?: number;
  },
  rotation: number | undefined
): Promise<WriteResult> {
  // Before any vault write; the mutation (or the filing) re-checks it after
  // its own authorization. `row` came from _sharedRowFor, which already
  // required read access through the project, so the key is no news here.
  assertUnchangedSince(row.key, row.version, args.expectedVersion);
  const reach = args.reach === undefined ? undefined : toReach(args.reach);
  const protectedEnvs: string[] = await ctx.runQuery(
    internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
    {
      projectId: row.holderId,
      variableId: args.variableId,
      environments: args.environments,
      reach,
    }
  );
  const vaultRef =
    args.value === undefined
      ? undefined
      : (
          await ctx.runAction(internal.features.vault.vault.createSecret, {
            name: row.key,
            value: args.value,
            organizationId: row.organizationId,
            projectId: row.holderId,
          })
        ).id;
  try {
    if (protectedEnvs.length > 0) {
      const requestId: Id<"changeRequests"> = await ctx.runMutation(
        internal.features.changeRequests.mutations.createStaged,
        {
          projectId: row.holderId,
          resourceType: "variable",
          kind: "update",
          targetId: args.variableId,
          environments: args.environments ?? row.environments,
          payload: JSON.stringify({
            description: args.description,
            environments: args.environments,
            isSensitive: args.isSensitive,
            rotationFrequencyDays: rotation,
            reach,
          }),
          vaultRef,
          label: row.key,
          source: "web",
          expectedVersion: args.expectedVersion,
        }
      );
      return { requested: true, requestId };
    }
    await ctx.runMutation(internal.features.shared.mutations._update, {
      variableId: args.variableId,
      vaultRef,
      environments: args.environments,
      description: args.description,
      isSensitive: args.isSensitive,
      rotationFrequencyDays: rotation,
      reach: args.reach,
      expectedVersion: args.expectedVersion,
    });
    return { variableId: args.variableId };
  } catch (error) {
    if (vaultRef !== undefined) {
      await ctx
        .runAction(internal.features.vault.vault.deleteSecret, { vaultRef })
        .catch(() => {});
    }
    throw error;
  }
}

/**
 * Edit a shared variable from one project. `scope: "all"` edits the shared
 * row for every project it reaches. `scope: "this"` writes an own value in
 * `viaProjectId` (creating the override, or updating the existing one) and
 * leaves the shared row alone; with no new value it starts from the shared
 * one, which needs the right to reveal it there (`forProject` canReveal).
 */
export const update = action({
  args: {
    variableId: v.id("environmentVariables"),
    viaProjectId: v.id("projects"),
    value: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
    description: v.optional(v.string()),
    isSensitive: v.optional(v.boolean()),
    /** Days between rotations; null clears it; absent leaves it as is. */
    rotationFrequencyDays: v.optional(v.union(v.number(), v.null())),
    /** Scope "all" only: move the row to these projects in the same write. */
    reach: v.optional(reachValidator),
    /**
     * The version the drawer opened: the shared row's for "all", the own
     * row's for "this" (ignored when there is none yet). If the row moved
     * on, nothing is written.
     */
    expectedVersion: v.optional(v.number()),
    /**
     * Scope "this", opened with no own row: the save expects there still to
     * be none, so an own value someone created meanwhile is never
     * overwritten.
     */
    expectOwnAbsent: v.optional(v.boolean()),
    scope: v.union(v.literal("all"), v.literal("this")),
  },
  returns: writeResult,
  handler: async (ctx, args): Promise<WriteResult> => {
    const row: SharedRowForProject = await ctx.runQuery(
      internal.features.shared.queries._sharedRowFor,
      { variableId: args.variableId, projectId: args.viaProjectId }
    );
    // The variable cores take 0 to clear a schedule; their rotation gate and
    // limit apply exactly as on any variable edit.
    const rotation =
      args.rotationFrequencyDays === null ? 0 : args.rotationFrequencyDays;
    // Checked here as well as in updateCore: a protected edit is staged as a
    // proposal first, and a value updateCore would refuse must never reach
    // the approval inbox.
    if (rotation !== undefined && (rotation < 0 || rotation > 3650)) {
      throw new ConvexError(
        "Rotation frequency must be between 0 and 3650 days"
      );
    }

    if (args.scope === "all") return updateShared(ctx, row, args, rotation);
    if (args.reach !== undefined) {
      throw new ConvexError("Only an edit for every project changes the list.");
    }
    // Before any vault read or write; _sharedRowFor already required read
    // access through this project, so naming the key tells nothing new.
    if (args.expectOwnAbsent === true && row.ownVariableId !== null) {
      throw new ConvexError(staleEditMessage(row.key));
    }

    if (row.ownVariableId !== null) {
      const result = await ctx.runAction(
        api.features.variables.values.updateWithValue,
        {
          variableId: row.ownVariableId,
          value: args.value,
          environments: args.environments,
          description: args.description,
          isSensitive: args.isSensitive,
          rotationFrequencyDays: rotation,
          source: "web",
          expectedVersion: args.expectedVersion,
        }
      );
      return "requested" in result ? result : { variableId: result._id };
    }

    // Starting from the shared value copies a secret into a row the caller
    // will own, so it needs the right to read that value through this
    // project, exactly as revealing it would.
    if (args.value === undefined && !row.canReveal) {
      throw new ConvexError(
        "You cannot read the shared value in this project. Enter a new value for it here."
      );
    }
    const value =
      args.value ??
      (await ctx.runAction(internal.features.vault.vault.readSecret, {
        vaultRef: row.vaultRef,
      }));
    const result = await ctx.runAction(
      api.features.variables.values.createWithValue,
      {
        projectId: args.viaProjectId,
        key: row.key,
        value,
        environments: args.environments ?? row.environments,
        description: args.description ?? row.description,
        isSensitive: args.isSensitive ?? row.isSensitive,
        rotationFrequencyDays: newOwnRotation(
          rotation,
          row.rotationFrequencyDays
        ),
        source: "web",
      }
    );
    return "requested" in result ? result : { variableId: result._id };
  },
});

/**
 * The schedule a new own value starts on: the shared one when the edit left
 * rotation alone (undefined), none when it cleared it (0), else the one set.
 */
function newOwnRotation(
  rotation: number | undefined,
  shared: number | null | undefined
): number | undefined {
  const days = rotation === undefined ? shared : rotation;
  return days !== null && days !== undefined && days > 0 ? days : undefined;
}
