import { isRateLimitError } from "@convex-dev/rate-limiter";
import { v, ConvexError, type Infer } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  authorizeAccountAccess,
  authorizeFileAccess,
  authorizeVariableAccess,
  requireFileAccess,
  requireVariableAccess,
} from "../../lib/authHelpers";
import {
  getRoleProfile,
  hasCapability,
  isEnvironmentScopeAllowed,
  isSuspendedMembership,
} from "../../lib/authz";
import { CAPABILITY_KEYS, type CapabilityKey } from "../../lib/capabilities";
import {
  oauthRateKey,
  requireMcpGate,
  requireOAuthUser,
  verifyOAuthToken,
} from "../../lib/mcpOAuth";
import { pool, VAULT_POOL_WIDTH } from "../../lib/pool";
import {
  protectedEnvironmentsIn,
  touchedEnvironments,
} from "../../lib/protection";
import { rateLimiter } from "../../lib/rateLimits";
import {
  assertValidWebsiteUrl,
  removeCore as removeAccountCore,
  restoreCore as restoreAccountCore,
} from "../accounts/mutations";
import { deletedAccountsFor } from "../accounts/queries";
import { updateAccountAs, type AccountWriteResult } from "../accounts/values";
import {
  cancelCore,
  fileChangeRequest,
  type FileChangeRequestArgs,
} from "../changeRequests/mutations";
import { requireDocAccess } from "../docs/helpers";
import {
  publishCore,
  removeCore as removeDocCore,
  restoreCore as restoreDocCore,
  unpublishCore,
} from "../docs/mutations";
import { trashedDocsFor } from "../docs/queries";
import { checkBooleanFeature } from "../featureRegistry/gates";
import {
  filePathConflictMessage,
  findFilePathConflicts,
  normalizeFileMode,
  normalizeFileName,
  normalizeFilePath,
} from "../files/helpers";
import {
  detachEnvironmentCore as detachFileCore,
  removeCore as removeFileCore,
  restoreCore as restoreFileCore,
  updateCore as updateFileCore,
} from "../files/mutations";
import { deletedFilesFor } from "../files/queries";
import { updateProjectCore } from "../projects/mutations";
import {
  assertValidVariableFields,
  assertWithinEnvironmentScope,
} from "../variables/helpers";
import {
  batchVariableValidator,
  createManyCore,
  detachEnvironmentCore as detachVariableCore,
  removeCore as removeVariableCore,
  restoreCore as restoreVariableCore,
  updateCore as updateVariableCore,
} from "../variables/mutations";
import { deletedVariablesFor } from "../variables/queries";
import { matchesStored } from "../variables/values";
import { PURGE_RETENTION_DAYS } from "../vault/gc";
import { recordValueHash } from "../vault/hashes";
import { vaultCreate } from "../vault/vault";
import { consumeRateLimit } from "./helpers";
import { requireAgentVisibleProject } from "./oauth";
import {
  assertNoPendingUpdate,
  deleteVaultObject,
  findAccount,
  findFileAtPath,
  findVariable,
  organizationArg,
  projectArgs,
  readCredentials,
  resolveProject,
  startWrite,
  writeResultValidator,
  type ResolvedProject,
  type WriteResult,
} from "./oauthResources";

/**
 * MCP tools that manage what a project already holds: bulk variable writes,
 * edits, trash and restore, documentation publishing, project details.
 *
 * Same contract as oauthResources.ts: verify the token, then run the core the
 * dashboard runs as that person. A write that touches a protected environment
 * is filed as a change request, never applied. Nothing here empties the trash,
 * deletes a project, or approves a request.
 */

// ─── Role ────────────────────────────────────────────────────────────────────

/**
 * Every capability this person holds in at least one organization whose plan
 * includes MCP. The web route builds the tool list from it, so a role sees the
 * tools it can use. It only shapes the list: each tool checks the role in the
 * organization it is called for.
 */
export const toolAccess = action({
  args: { token: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args): Promise<CapabilityKey[]> => {
    const principal = await verifyOAuthToken(args.token);
    await consumeRateLimit(ctx, "apiMetadata", oauthRateKey(principal));
    return await ctx.runQuery(internal.features.api.oauthManage._toolAccess, {
      workosId: principal.workosId,
    });
  },
});

export const _toolAccess = internalQuery({
  args: { workosId: v.string() },
  handler: async (ctx, args): Promise<CapabilityKey[]> => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_workos_id", (q) => q.eq("workosId", args.workosId))
      .first();
    if (!user || user.isBanned) return [];
    const memberships = await ctx.db
      .query("organizationMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const held = new Set<CapabilityKey>();
    for (const membership of memberships) {
      if (isSuspendedMembership(membership)) continue;
      const gate = await checkBooleanFeature(
        ctx.db,
        membership.organizationId,
        "mcp_server"
      );
      if (!gate.allowed) continue;
      const profile = await getRoleProfile(ctx, membership.role);
      for (const key of CAPABILITY_KEYS) {
        if (hasCapability(profile, key)) held.add(key);
      }
    }
    return [...held];
  },
});

// ─── Shared pieces ───────────────────────────────────────────────────────────

/** Files the write as a change request and answers the way every tool does. */
async function propose(
  ctx: MutationCtx,
  user: Doc<"users">,
  project: Doc<"projects">,
  protectedEnvironments: string[],
  change: Omit<FileChangeRequestArgs, "projectId" | "source" | "payload"> & {
    payload?: Record<string, unknown>;
  }
): Promise<Extract<WriteResult, { status: "proposed" }>> {
  if (change.kind === "update" && change.targetId !== undefined) {
    await assertNoPendingUpdate(ctx, user._id, change.targetId, change.label);
  }
  const requestId = await fileChangeRequest(
    ctx,
    {
      ...change,
      projectId: project._id,
      payload: JSON.stringify(change.payload ?? {}),
      source: "mcp",
    },
    user
  );
  return { status: "proposed", requestId, protectedEnvironments };
}

const removeResultValidator = v.union(
  v.object({
    status: v.literal("trashed"),
    // Where a separate item with the same key or path still exists. It has
    // its own value, so deleting this one never touches it.
    stillIn: v.optional(v.array(v.string())),
  }),
  // The row covers other environments, which keep it.
  v.object({
    status: v.literal("removed_from_environment"),
    remainingEnvironments: v.array(v.string()),
  }),
  v.object({
    status: v.literal("proposed"),
    requestId: v.id("changeRequests"),
    protectedEnvironments: v.array(v.string()),
  })
);
type RemoveResult = Infer<typeof removeResultValidator>;

function trashedResult(stillIn: string[]): RemoveResult {
  return stillIn.length > 0
    ? { status: "trashed", stillIn }
    : { status: "trashed" };
}

/** Why one entry was refused, in words a person may read. */
function refusalReason(error: unknown): string {
  if (isRateLimitError(error)) {
    return "Too many changes at once. Try this one again in a minute.";
  }
  return error instanceof ConvexError && typeof error.data === "string"
    ? error.data
    : "This change was refused";
}

// ─── Variables: many at once ─────────────────────────────────────────────────

/** One call's ceiling. Each entry costs a vault write and a few rows. */
const MAX_SET_VARIABLES = 200;

const setEntryValidator = v.object({
  key: v.string(),
  value: v.string(),
  description: v.optional(v.string()),
  isSensitive: v.optional(v.boolean()),
});
type SetEntry = Infer<typeof setEntryValidator>;

const setResultValidator = v.object({
  created: v.array(v.string()),
  updated: v.array(v.string()),
  unchanged: v.array(v.string()),
  proposed: v.array(
    v.object({ key: v.string(), requestId: v.id("changeRequests") })
  ),
  refused: v.array(v.object({ key: v.string(), reason: v.string() })),
  // Keys that now have their own value here instead of the shared one.
  overridesShared: v.array(v.string()),
});
type SetResult = Infer<typeof setResultValidator>;

type SetTarget = {
  variableId: Id<"environmentVariables">;
  vaultRef: string;
  version: number;
  environments: string[];
  isProtected: boolean;
  description?: string;
  isSensitive: boolean;
};
type SetPlan = ResolvedProject & {
  createsAreProtected: boolean;
  targets: { key: string; target: SetTarget | null }[];
  shared: { key: string; vaultRef: string }[];
  refused: { key: string; reason: string }[];
};

/**
 * Creates or updates many variables in one environment, the `.env` shape.
 *
 * A key this person may not write is refused on its own and the rest go
 * ahead. Everything written directly lands in one transaction, so a failure
 * leaves the project as it was. Keys that touch a protected environment are
 * filed as change requests after that.
 */
export const setVariables = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    environment: v.string(),
    variables: v.array(setEntryValidator),
  },
  returns: setResultValidator,
  handler: async (ctx, args): Promise<SetResult> => {
    if (args.variables.length === 0) {
      throw new ConvexError("Pass at least one variable");
    }
    if (args.variables.length > MAX_SET_VARIABLES) {
      throw new ConvexError(
        `Pass at most ${MAX_SET_VARIABLES} variables per call`
      );
    }
    const entries = new Map(args.variables.map((entry) => [entry.key, entry]));
    if (entries.size !== args.variables.length) {
      throw new ConvexError("The same key appears more than once in this call");
    }
    const principal = await startWrite(ctx, args.token, [args.environment]);
    const plan: SetPlan = await ctx.runQuery(
      internal.features.api.oauthManage._planSetVariables,
      {
        workosId: principal.workosId,
        organization: args.organization,
        projectSlug: args.projectSlug,
        environment: args.environment,
        variables: args.variables.map(({ key, description }) => ({
          key,
          description,
        })),
      }
    );

    const result: SetResult = {
      created: [],
      updated: [],
      unchanged: [],
      proposed: [],
      refused: plan.refused,
      overridesShared: [],
    };
    const sharedRefs = new Map(
      plan.shared.map((row) => [row.key, row.vaultRef])
    );

    // What actually differs. Compared by keyed hash when both sides have one.
    const compared = await pool(
      plan.targets,
      VAULT_POOL_WIDTH,
      async ({ key, target }) => {
        const entry = entries.get(key) as SetEntry;
        const storedRef = target?.vaultRef ?? sharedRefs.get(key);
        const sameValue =
          storedRef !== undefined &&
          (await matchesStored(
            ctx,
            plan.organizationId,
            entry.value,
            storedRef
          ));
        return { entry, target, sameValue };
      }
    );
    const changes = compared.filter(({ entry, target, sameValue }) => {
      const sameDetails =
        !target ||
        ((entry.description === undefined ||
          entry.description === target.description) &&
          (entry.isSensitive === undefined ||
            entry.isSensitive === target.isSensitive));
      if (sameValue && sameDetails) {
        result.unchanged.push(entry.key);
        return false;
      }
      return true;
    });

    const minted: string[] = [];
    const encrypt = async (entry: SetEntry): Promise<string> => {
      const { id } = await vaultCreate({
        name: entry.key,
        value: entry.value,
        organizationId: plan.organizationId,
        projectId: plan.projectId,
      });
      minted.push(id);
      await recordValueHash(ctx, {
        organizationId: plan.organizationId,
        vaultRef: id,
        value: entry.value,
      });
      return id;
    };

    try {
      const sealed = await pool(
        changes,
        VAULT_POOL_WIDTH,
        async (change) => ({
          ...change,
          vaultRef:
            change.target && change.sameValue
              ? undefined
              : await encrypt(change.entry),
        }),
        { serialFirst: true }
      );
      const needsReview = ({ target }: (typeof sealed)[number]) =>
        target ? target.isProtected : plan.createsAreProtected;
      const direct = sealed.filter((change) => !needsReview(change));

      if (direct.length > 0) {
        await ctx.runMutation(
          internal.features.api.oauthManage._applySetVariables,
          {
            projectId: plan.projectId,
            organizationId: plan.organizationId,
            userId: plan.userId,
            creates: direct.flatMap(({ entry, target, vaultRef }) =>
              target || vaultRef === undefined
                ? []
                : [
                    {
                      key: entry.key,
                      vaultRef,
                      description: entry.description,
                      environments: [args.environment],
                      isSensitive: entry.isSensitive ?? false,
                    },
                  ]
            ),
            updates: direct.flatMap(({ entry, target, vaultRef }) =>
              target
                ? [
                    {
                      variableId: target.variableId,
                      vaultRef,
                      description: entry.description,
                      isSensitive: entry.isSensitive,
                      expectedVersion: target.version,
                    },
                  ]
                : []
            ),
          }
        );
      }
      for (const { entry, target, vaultRef } of direct) {
        // Referenced by a row now, so no longer ours to clean up.
        if (vaultRef) minted.splice(minted.indexOf(vaultRef), 1);
        (target ? result.updated : result.created).push(entry.key);
        if (!target && sharedRefs.has(entry.key)) {
          result.overridesShared.push(entry.key);
        }
      }

      for (const { entry, target, vaultRef } of sealed.filter(needsReview)) {
        try {
          const requestId: Id<"changeRequests"> = await ctx.runMutation(
            internal.features.changeRequests.mutations.createStaged,
            {
              projectId: plan.projectId,
              resourceType: "variable",
              kind: target ? "update" : "create",
              targetId: target?.variableId,
              environments: target?.environments ?? [args.environment],
              payload: JSON.stringify(
                target
                  ? {
                      description: entry.description,
                      isSensitive: entry.isSensitive,
                    }
                  : {
                      key: entry.key,
                      description: entry.description,
                      environments: [args.environment],
                      isSensitive: entry.isSensitive ?? false,
                    }
              ),
              vaultRef,
              label: entry.key,
              source: "mcp",
              requestedBy: plan.userId,
            }
          );
          if (vaultRef) minted.splice(minted.indexOf(vaultRef), 1);
          result.proposed.push({ key: entry.key, requestId });
        } catch (error) {
          result.refused.push({
            key: entry.key,
            reason: refusalReason(error),
          });
        }
      }
    } finally {
      // Whatever no row or request points at.
      await deleteVaultObjects(ctx, minted);
    }
    return result;
  },
});

async function deleteVaultObjects(ctx: ActionCtx, refs: readonly string[]) {
  await pool(refs, VAULT_POOL_WIDTH, (ref) => deleteVaultObject(ctx, ref));
}

export const _planSetVariables = internalQuery({
  args: {
    ...projectArgs,
    environment: v.string(),
    variables: v.array(
      v.object({ key: v.string(), description: v.optional(v.string()) })
    ),
  },
  handler: async (ctx, args): Promise<SetPlan> => {
    const { user, project } = await resolveProject(ctx, args);
    const { environmentScope, profile } = await authorizeVariableAccess(ctx, {
      userId: user._id,
      projectId: project._id,
      action: "project:read",
      preloadedProject: project,
    });
    assertWithinEnvironmentScope(environmentScope, [args.environment]);
    const canCreate = hasCapability(profile, "project.variables.create");
    const createsAreProtected =
      protectedEnvironmentsIn(project, [args.environment]).length > 0;

    // Refiling a key that already waits for review returns the old request
    // with the old value, so those keys are refused with the reason instead.
    const waiting = createsAreProtected
      ? await ctx.db
          .query("changeRequests")
          .withIndex("by_project_status", (q) =>
            q.eq("projectId", project._id).eq("status", "pending")
          )
          .filter((q) =>
            q.and(
              q.eq(q.field("requestedBy"), user._id),
              q.eq(q.field("resourceType"), "variable"),
              q.eq(q.field("kind"), "create")
            )
          )
          .collect()
      : [];

    const targets: SetPlan["targets"] = [];
    const refused: SetPlan["refused"] = [];
    for (const entry of args.variables) {
      try {
        assertValidVariableFields(entry);
        const rows = await ctx.db
          .query("environmentVariables")
          .withIndex("by_project_and_key", (q) =>
            q.eq("projectId", project._id).eq("key", entry.key)
          )
          .take(50);
        const row = rows.find(
          (candidate) =>
            candidate.deletedAt === undefined &&
            candidate.environments.includes(args.environment)
        );
        if (!row) {
          if (!canCreate) {
            throw new ConvexError("Your role cannot create variables");
          }
          if (waiting.some((request) => request.label === entry.key)) {
            throw new ConvexError(
              "This key is already waiting for review. Cancel that request first, or wait for it."
            );
          }
          targets.push({ key: entry.key, target: null });
          continue;
        }
        const access = await requireVariableAccess(
          ctx,
          user._id,
          row,
          "read",
          project
        ).catch(() => null);
        if (access !== "write") {
          // Someone who may create learns a key is taken either way, as in
          // the dashboard. For anyone else a hidden key reads as missing.
          throw new ConvexError(
            access === null && !canCreate
              ? "Your role cannot create variables"
              : "You have no write access to this key"
          );
        }
        const isProtected =
          protectedEnvironmentsIn(project, row.environments).length > 0;
        if (isProtected) {
          await assertNoPendingUpdate(ctx, user._id, row._id, entry.key);
        }
        targets.push({
          key: entry.key,
          target: {
            variableId: row._id,
            vaultRef: row.vaultRef,
            version: row.version,
            environments: row.environments,
            isProtected,
            description: row.description,
            isSensitive: row.isSensitive,
          },
        });
      } catch (error) {
        refused.push({ key: entry.key, reason: refusalReason(error) });
      }
    }

    const creating = new Set(
      targets.filter(({ target }) => !target).map(({ key }) => key)
    );
    const shared: { key: string; vaultRef: string }[] =
      creating.size === 0
        ? []
        : (
            await ctx.runQuery(
              internal.features.variables.queries._sharedForPush,
              {
                projectId: project._id,
                environment: args.environment,
                userId: user._id,
              }
            )
          ).filter((row: { key: string }) => creating.has(row.key));

    return {
      userId: user._id,
      organizationId: project.organizationId,
      projectId: project._id,
      createsAreProtected,
      targets,
      shared,
      refused,
    };
  },
});

export const _applySetVariables = internalMutation({
  args: {
    projectId: v.id("projects"),
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    creates: v.array(batchVariableValidator),
    updates: v.array(
      v.object({
        variableId: v.id("environmentVariables"),
        vaultRef: v.optional(v.string()),
        description: v.optional(v.string()),
        isSensitive: v.optional(v.boolean()),
        expectedVersion: v.number(),
      })
    ),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (args.creates.length > 0) {
      await rateLimiter.limit(ctx, "variableBatchCreate", {
        key: args.organizationId,
        count: args.creates.length,
        throws: true,
      });
    }
    await createManyCore(ctx, {
      projectId: args.projectId,
      createdBy: args.userId,
      variables: args.creates,
    });
    for (const update of args.updates) {
      await updateVariableCore(ctx, {
        ...update,
        updatedBy: args.userId,
        changeReason: "Updated over MCP",
      });
    }
    return null;
  },
});

// ─── Variables: delete ───────────────────────────────────────────────────────

const MAX_DELETE_VARIABLES = 100;

const deletedVariablesValidator = v.array(
  v.object({
    key: v.string(),
    result: removeResultValidator,
    // Environments where the project reads this key from a shared variable
    // again, now that its own value is gone.
    sharedValueIn: v.optional(v.array(v.string())),
  })
);
type DeletedVariables = Infer<typeof deletedVariablesValidator>;

export const deleteVariables = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    environment: v.string(),
    keys: v.array(v.string()),
    allEnvironments: v.optional(v.boolean()),
  },
  returns: deletedVariablesValidator,
  handler: async (ctx, args): Promise<DeletedVariables> => {
    const { token, ...rest } = args;
    const principal = await startWrite(ctx, token, [args.environment]);
    return await ctx.runMutation(
      internal.features.api.oauthManage._deleteVariables,
      { ...rest, workosId: principal.workosId }
    );
  },
});

/** All or nothing: one refused key leaves every variable where it was. */
export const _deleteVariables = internalMutation({
  args: {
    ...projectArgs,
    environment: v.string(),
    keys: v.array(v.string()),
    allEnvironments: v.optional(v.boolean()),
  },
  returns: deletedVariablesValidator,
  handler: async (ctx, args): Promise<DeletedVariables> => {
    const keys = [...new Set(args.keys)];
    if (keys.length === 0) throw new ConvexError("Pass at least one key");
    if (keys.length > MAX_DELETE_VARIABLES) {
      throw new ConvexError(
        `Pass at most ${MAX_DELETE_VARIABLES} keys per call`
      );
    }
    const { user, project } = await resolveProject(ctx, args);
    await authorizeVariableAccess(ctx, {
      userId: user._id,
      projectId: project._id,
      action: "project:delete_variable",
      preloadedProject: project,
    });
    if (keys.length > 1) {
      const gate = await checkBooleanFeature(
        ctx.db,
        project.organizationId,
        "bulk_delete"
      );
      if (!gate.allowed) {
        throw new ConvexError(
          "Deleting several variables at once is not included in this organization's plan. Delete them one at a time."
        );
      }
    }

    const results: DeletedVariables = [];
    const freed = new Map<string, string[]>();
    for (const key of keys) {
      const { variable } = await findVariable(
        ctx,
        user._id,
        project,
        args.environment,
        key
      );
      const remaining = args.allEnvironments
        ? []
        : variable.environments.filter((env) => env !== args.environment);
      const protectedEnvironments = protectedEnvironmentsIn(
        project,
        variable.environments
      );
      let result: RemoveResult;
      if (protectedEnvironments.length > 0) {
        result = await propose(ctx, user, project, protectedEnvironments, {
          resourceType: "variable",
          kind: remaining.length > 0 ? "update" : "delete",
          targetId: variable._id,
          payload: remaining.length > 0 ? { environments: remaining } : {},
          label: key,
        });
      } else if (remaining.length > 0) {
        await detachVariableCore(ctx, {
          variableId: variable._id,
          environment: args.environment,
          actorId: user._id,
        });
        result = {
          status: "removed_from_environment",
          remainingEnvironments: remaining,
        };
      } else {
        await removeVariableCore(ctx, {
          variableId: variable._id,
          deletedBy: user._id,
        });
        const others: string[] = [];
        for (const row of await ctx.db
          .query("environmentVariables")
          .withIndex("by_project_and_key", (q) =>
            q.eq("projectId", project._id).eq("key", key)
          )
          .take(50)) {
          if (row.deletedAt !== undefined) continue;
          const readable = await requireVariableAccess(
            ctx,
            user._id,
            row,
            "read",
            project
          ).catch(() => null);
          if (readable) others.push(...row.environments);
        }
        result = trashedResult(others);
      }
      results.push({ key, result });
      if (result.status === "trashed") freed.set(key, variable.environments);
      if (result.status === "removed_from_environment") {
        freed.set(key, [args.environment]);
      }
    }

    const sharedIn = new Map<string, string[]>();
    for (const environment of new Set([...freed.values()].flat())) {
      const shared: { key: string }[] = await ctx.runQuery(
        internal.features.variables.queries._sharedForPush,
        { projectId: project._id, environment, userId: user._id }
      );
      for (const { key } of shared) {
        if (!freed.get(key)?.includes(environment)) continue;
        sharedIn.set(key, [...(sharedIn.get(key) ?? []), environment]);
      }
    }
    return results.map((entry) => {
      const sharedValueIn = sharedIn.get(entry.key);
      return sharedValueIn ? { ...entry, sharedValueIn } : entry;
    });
  },
});

// ─── Secret files ────────────────────────────────────────────────────────────

const fileEditArgs = {
  path: v.string(),
  environment: v.optional(v.string()),
  newPath: v.optional(v.string()),
  name: v.optional(v.string()),
  mode: v.optional(v.string()),
  description: v.optional(v.string()),
  environments: v.optional(v.array(v.string())),
};

/** Details only; envpilot_upload_file with replace swaps the contents. */
export const updateFile = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    ...fileEditArgs,
  },
  returns: writeResultValidator,
  handler: async (ctx, args): Promise<WriteResult> => {
    const { token, ...rest } = args;
    const principal = await startWrite(ctx, token, args.environments);
    return await ctx.runMutation(
      internal.features.api.oauthManage._updateFile,
      { ...rest, workosId: principal.workosId }
    );
  },
});

export const _updateFile = internalMutation({
  args: { ...projectArgs, ...fileEditArgs },
  returns: writeResultValidator,
  handler: async (ctx, args): Promise<WriteResult> => {
    // Normalized before the protected branch too, so a request never waits
    // for review with a path or mode that could not be applied.
    const changes = {
      name: args.name === undefined ? undefined : normalizeFileName(args.name),
      path:
        args.newPath === undefined
          ? undefined
          : normalizeFilePath(args.newPath),
      mode: args.mode === undefined ? undefined : normalizeFileMode(args.mode),
      description: args.description,
      environments: args.environments,
    };
    if (Object.values(changes).every((change) => change === undefined)) {
      throw new ConvexError("Pass at least one thing to change");
    }
    const { user, project } = await resolveProject(ctx, args);
    const file = await findFileAtPath(
      ctx,
      user._id,
      project,
      args.path,
      args.environment
    );
    if (!file) throw new ConvexError(`No secret file at "${args.path}"`);
    if (changes.environments?.length === 0) {
      throw new ConvexError("Pass at least one environment");
    }
    const writable = await requireFileAccess(
      ctx,
      user._id,
      file,
      "write",
      project
    ).catch(() => null);
    if (!writable) {
      throw new ConvexError(`Your role cannot change "${file.path}"`);
    }
    const protectedEnvironments = protectedEnvironmentsIn(
      project,
      touchedEnvironments(file.environments, changes.environments)
    );
    if (protectedEnvironments.length > 0) {
      // The core checks these when the request is applied. Checked here too,
      // so nobody reviews a change that could never land.
      const { environmentScope } = await authorizeFileAccess(ctx, {
        userId: user._id,
        projectId: project._id,
        action: "project:read",
        preloadedProject: project,
      });
      const path = changes.path ?? file.path;
      const environments = changes.environments ?? file.environments;
      assertWithinEnvironmentScope(environmentScope, environments);
      const clashes = await findFilePathConflicts(ctx, {
        projectId: project._id,
        path,
        environments,
        excludeFileId: file._id,
      });
      if (clashes.length > 0) {
        throw new ConvexError(filePathConflictMessage(path, clashes));
      }
      return await propose(ctx, user, project, protectedEnvironments, {
        resourceType: "file",
        kind: "update",
        targetId: file._id,
        payload: changes,
        label: file.path,
      });
    }
    await updateFileCore(ctx, {
      fileId: file._id,
      userId: user._id,
      ...changes,
    });
    return { status: "updated" };
  },
});

export const deleteFile = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    path: v.string(),
    environment: v.optional(v.string()),
    allEnvironments: v.optional(v.boolean()),
  },
  returns: removeResultValidator,
  handler: async (ctx, args): Promise<RemoveResult> => {
    const { token, ...rest } = args;
    const principal = await startWrite(
      ctx,
      token,
      args.environment === undefined ? undefined : [args.environment]
    );
    return await ctx.runMutation(
      internal.features.api.oauthManage._deleteFile,
      { ...rest, workosId: principal.workosId }
    );
  },
});

export const _deleteFile = internalMutation({
  args: {
    ...projectArgs,
    path: v.string(),
    environment: v.optional(v.string()),
    allEnvironments: v.optional(v.boolean()),
  },
  returns: removeResultValidator,
  handler: async (ctx, args): Promise<RemoveResult> => {
    const { user, project } = await resolveProject(ctx, args);
    await authorizeFileAccess(ctx, {
      userId: user._id,
      projectId: project._id,
      action: "project:delete_file",
      preloadedProject: project,
    });
    const file = await findFileAtPath(
      ctx,
      user._id,
      project,
      args.path,
      args.environment
    );
    if (!file) throw new ConvexError(`No secret file at "${args.path}"`);
    const { environment } = args;
    if (
      environment === undefined &&
      !args.allEnvironments &&
      file.environments.length > 1
    ) {
      throw new ConvexError(
        `"${file.path}" covers ${file.environments.join(", ")}. Pass environment to remove it from one, or all_environments to trash it.`
      );
    }
    const remaining =
      environment === undefined || args.allEnvironments
        ? []
        : file.environments.filter((env) => env !== environment);
    const protectedEnvironments = protectedEnvironmentsIn(
      project,
      file.environments
    );
    if (protectedEnvironments.length > 0) {
      return await propose(ctx, user, project, protectedEnvironments, {
        resourceType: "file",
        kind: remaining.length > 0 ? "update" : "delete",
        targetId: file._id,
        payload: remaining.length > 0 ? { environments: remaining } : {},
        label: file.path,
      });
    }
    if (environment !== undefined && remaining.length > 0) {
      await detachFileCore(ctx, {
        fileId: file._id,
        environment,
        userId: user._id,
      });
      return {
        status: "removed_from_environment",
        remainingEnvironments: remaining,
      };
    }
    await removeFileCore(ctx, { fileId: file._id, deletedBy: user._id });
    const others: string[] = [];
    for (const row of await ctx.db
      .query("projectFiles")
      .withIndex("by_project_and_path", (q) =>
        q.eq("projectId", project._id).eq("path", file.path)
      )
      .take(50)) {
      if (row.deletedAt !== undefined) continue;
      const readable = await requireFileAccess(
        ctx,
        user._id,
        row,
        "read",
        project
      ).catch(() => null);
      if (readable) others.push(...row.environments);
    }
    return trashedResult(others);
  },
});

// ─── Shared accounts ─────────────────────────────────────────────────────────

export const updateAccount = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    name: v.string(),
    newName: v.optional(v.string()),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
    websiteUrl: v.optional(v.string()),
    description: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
  },
  returns: writeResultValidator,
  handler: async (ctx, args): Promise<WriteResult> => {
    const { newName, username, password, websiteUrl, description } = args;
    if (
      [newName, username, password, websiteUrl, description].every(
        (change) => change === undefined
      ) &&
      args.environments === undefined
    ) {
      throw new ConvexError("Pass at least one thing to change");
    }
    const principal = await startWrite(ctx, args.token, args.environments);
    const target: ResolvedProject & {
      accountId: Id<"projectAccounts">;
      vaultRef: string;
      protectedEnvironments: string[];
    } = await ctx.runQuery(
      internal.features.api.oauthManage._preflightAccountUpdate,
      {
        workosId: principal.workosId,
        organization: args.organization,
        projectSlug: args.projectSlug,
        name: args.name,
        newName,
        websiteUrl,
        environments: args.environments,
      }
    );
    // The vault holds the pair as one value, so changing one half keeps the
    // stored other half. It is never returned to the caller.
    const current =
      (username === undefined) === (password === undefined)
        ? undefined
        : await readCredentials(target.vaultRef, args.name);
    const result: AccountWriteResult = await updateAccountAs(
      ctx,
      target.userId,
      {
        accountId: target.accountId,
        name: newName,
        username: username ?? current?.username,
        password: password ?? current?.password,
        websiteUrl,
        description,
        environments: args.environments,
        source: "mcp",
      }
    );
    return "requested" in result
      ? {
          status: "proposed",
          requestId: result.requestId,
          protectedEnvironments: target.protectedEnvironments,
        }
      : { status: "updated" };
  },
});

/** Refuses what the update would refuse, before the login reaches the vault. */
export const _preflightAccountUpdate = internalQuery({
  args: {
    ...projectArgs,
    name: v.string(),
    newName: v.optional(v.string()),
    websiteUrl: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    ResolvedProject & {
      accountId: Id<"projectAccounts">;
      vaultRef: string;
      protectedEnvironments: string[];
    }
  > => {
    const { user, project } = await resolveProject(ctx, args);
    const { account, access } = await findAccount(
      ctx,
      user._id,
      project,
      args.name
    );
    if (access !== "write") {
      throw new ConvexError(`Your role cannot change "${args.name}"`);
    }
    if (args.websiteUrl !== undefined) assertValidWebsiteUrl(args.websiteUrl);
    const { environmentScope } = await authorizeAccountAccess(ctx, {
      userId: user._id,
      projectId: project._id,
      action: "project:read",
      preloadedProject: project,
    });
    if (args.environments) {
      if (args.environments.length === 0) {
        throw new ConvexError("Pass at least one environment");
      }
      assertWithinEnvironmentScope(environmentScope, args.environments);
    }
    // Tools find accounts by name, so names stay unique over MCP.
    if (args.newName !== undefined && args.newName !== account.name) {
      if (args.newName.trim() === "") {
        throw new ConvexError("An account needs a name");
      }
      const { newName } = args;
      const sameName = await ctx.db
        .query("projectAccounts")
        .withIndex("by_project_and_name", (q) =>
          q.eq("projectId", project._id).eq("name", newName)
        )
        .take(20);
      if (
        sameName.some(
          (other) =>
            other.deletedAt === undefined &&
            isEnvironmentScopeAllowed(environmentScope, other.environments)
        )
      ) {
        throw new ConvexError(
          `An account named "${newName}" already exists in this project`
        );
      }
    }
    const protectedEnvironments = protectedEnvironmentsIn(
      project,
      touchedEnvironments(account.environments, args.environments)
    );
    if (protectedEnvironments.length > 0) {
      await assertNoPendingUpdate(ctx, user._id, account._id, account.name);
    }
    return {
      userId: user._id,
      organizationId: project.organizationId,
      projectId: project._id,
      accountId: account._id,
      vaultRef: account.vaultRef,
      protectedEnvironments,
    };
  },
});

export const deleteAccount = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    name: v.string(),
  },
  returns: removeResultValidator,
  handler: async (ctx, args): Promise<RemoveResult> => {
    const { token, ...rest } = args;
    const principal = await startWrite(ctx, token);
    return await ctx.runMutation(
      internal.features.api.oauthManage._deleteAccount,
      { ...rest, workosId: principal.workosId }
    );
  },
});

export const _deleteAccount = internalMutation({
  args: { ...projectArgs, name: v.string() },
  returns: removeResultValidator,
  handler: async (ctx, args): Promise<RemoveResult> => {
    const { user, project } = await resolveProject(ctx, args);
    await authorizeAccountAccess(ctx, {
      userId: user._id,
      projectId: project._id,
      action: "project:delete_account",
      preloadedProject: project,
    });
    const { account } = await findAccount(ctx, user._id, project, args.name);
    const protectedEnvironments = protectedEnvironmentsIn(
      project,
      account.environments
    );
    if (protectedEnvironments.length > 0) {
      return await propose(ctx, user, project, protectedEnvironments, {
        resourceType: "account",
        kind: "delete",
        targetId: account._id,
        label: account.name,
      });
    }
    await removeAccountCore(ctx, {
      accountId: account._id,
      deletedBy: user._id,
    });
    return { status: "trashed" };
  },
});

// ─── Documentation ───────────────────────────────────────────────────────────

const docActionValidator = v.union(
  v.literal("publish"),
  v.literal("unpublish"),
  v.literal("delete")
);

const docStateValidator = v.object({
  docId: v.id("docs"),
  slug: v.string(),
  projectSlug: v.string(),
  status: v.union(
    v.literal("published"),
    v.literal("draft"),
    v.literal("trashed")
  ),
});
type DocState = Infer<typeof docStateValidator>;

export const changeDocState = action({
  args: { token: v.string(), docId: v.id("docs"), action: docActionValidator },
  returns: docStateValidator,
  handler: async (ctx, args): Promise<DocState> => {
    const principal = await startWrite(ctx, args.token);
    return await ctx.runMutation(
      internal.features.api.oauthManage._changeDocState,
      {
        workosId: principal.workosId,
        docId: args.docId,
        action: args.action,
      }
    );
  },
});

export const _changeDocState = internalMutation({
  args: {
    workosId: v.string(),
    docId: v.id("docs"),
    action: docActionValidator,
  },
  returns: docStateValidator,
  handler: async (ctx, args): Promise<DocState> => {
    const user = await requireOAuthUser(ctx, args.workosId);
    const { doc, project } = await requireAgentVisibleProject(
      ctx,
      user._id,
      await ctx.db.get(args.docId)
    );
    // Someone else's draft cannot be read over MCP, so it cannot be published
    // or trashed from here either: that would act on text nobody looked at.
    if (doc.status !== "published" && doc.authorId !== user._id) {
      throw new ConvexError("Document not found");
    }
    const target = { docId: doc._id };
    const state = {
      docId: doc._id,
      slug: doc.slug,
      projectSlug: project.slug,
    };
    switch (args.action) {
      case "publish":
        await publishCore(ctx, user._id, target);
        return { ...state, status: "published" };
      case "unpublish":
        await unpublishCore(ctx, user._id, target);
        return { ...state, status: "draft" };
      case "delete":
        await removeDocCore(ctx, user._id, target);
        return { ...state, status: "trashed" };
    }
  },
});

// ─── Project details ─────────────────────────────────────────────────────────

const projectDetailsValidator = v.object({
  name: v.string(),
  slug: v.string(),
  description: v.optional(v.string()),
});
type ProjectDetails = Infer<typeof projectDetailsValidator>;

export const updateProject = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
  },
  returns: projectDetailsValidator,
  handler: async (ctx, args): Promise<ProjectDetails> => {
    const { token, ...rest } = args;
    const principal = await startWrite(ctx, token);
    return await ctx.runMutation(
      internal.features.api.oauthManage._updateProject,
      { ...rest, workosId: principal.workosId }
    );
  },
});

export const _updateProject = internalMutation({
  args: {
    ...projectArgs,
    name: v.optional(v.string()),
    description: v.optional(v.string()),
  },
  returns: projectDetailsValidator,
  handler: async (ctx, args): Promise<ProjectDetails> => {
    if (args.name === undefined && args.description === undefined) {
      throw new ConvexError("Pass a new name, a new description, or both");
    }
    const { user, project } = await resolveProject(ctx, args);
    await updateProjectCore(ctx, user, {
      projectId: project._id,
      name: args.name?.trim(),
      description: args.description,
    });
    return {
      name: args.name?.trim() ?? project.name,
      slug: project.slug,
      description: args.description ?? project.description,
    };
  },
});

// ─── Trash ───────────────────────────────────────────────────────────────────

const trashTypeValidator = v.union(
  v.literal("variable"),
  v.literal("file"),
  v.literal("account"),
  v.literal("doc")
);
type TrashType = Infer<typeof trashTypeValidator>;

const trashItemValidator = v.object({
  type: trashTypeValidator,
  id: v.string(),
  label: v.string(),
  environments: v.array(v.string()),
  deletedAt: v.number(),
  // Gone for good after this moment.
  restorableUntil: v.number(),
});
type TrashItem = Infer<typeof trashItemValidator>;

const TRASH_LIST_LIMIT = 200;
const RETENTION_MS = PURGE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * What this person may restore in one project, newest first. Each list
 * applies its own delete right and environment scope, so a role that may
 * restore nothing gets an empty trash.
 */
async function restorableItems(
  ctx: MutationCtx | Parameters<typeof trashedDocsFor>[0],
  userId: Id<"users">,
  project: Doc<"projects">
): Promise<TrashItem[]> {
  // Refuses a project this person cannot see.
  await requireDocAccess(ctx, userId, project._id);
  const args = { projectId: project._id };
  const [variables, files, accounts, docs] = await Promise.all([
    deletedVariablesFor(ctx, userId, args),
    deletedFilesFor(ctx, userId, args),
    deletedAccountsFor(ctx, userId, args),
    trashedDocsFor(ctx, userId, args),
  ]);
  const item = (
    type: TrashType,
    row: { _id: string; deletedAt: number; environments?: string[] },
    label: string
  ): TrashItem => ({
    type,
    id: row._id,
    label,
    environments: row.environments ?? [],
    deletedAt: row.deletedAt,
    restorableUntil: row.deletedAt + RETENTION_MS,
  });
  return [
    // Shared variables reach other projects; the dashboard restores those.
    ...variables
      .filter((row) => row.sharedFrom === undefined)
      .map((row) => item("variable", row, row.key)),
    ...files.map((row) => item("file", row, row.path)),
    ...accounts.map((row) => item("account", row, row.name)),
    ...docs.flatMap((row) =>
      row.deletedAt === undefined
        ? []
        : [item("doc", { ...row, deletedAt: row.deletedAt }, row.title)]
    ),
  ]
    .filter((row) => row.restorableUntil > Date.now())
    .sort((a, b) => b.deletedAt - a.deletedAt);
}

export const listTrash = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
  },
  returns: v.array(trashItemValidator),
  handler: async (ctx, args): Promise<TrashItem[]> => {
    const principal = await verifyOAuthToken(args.token);
    await consumeRateLimit(ctx, "apiMetadata", oauthRateKey(principal));
    return await ctx.runQuery(internal.features.api.oauthManage._listTrash, {
      workosId: principal.workosId,
      organization: args.organization,
      projectSlug: args.projectSlug,
    });
  },
});

export const _listTrash = internalQuery({
  args: projectArgs,
  returns: v.array(trashItemValidator),
  handler: async (ctx, args): Promise<TrashItem[]> => {
    const { user, project } = await resolveProject(ctx, args);
    return (await restorableItems(ctx, user._id, project)).slice(
      0,
      TRASH_LIST_LIMIT
    );
  },
});

const restoreResultValidator = v.union(
  v.object({
    status: v.literal("restored"),
    type: trashTypeValidator,
    label: v.string(),
  }),
  v.object({
    status: v.literal("proposed"),
    requestId: v.id("changeRequests"),
    protectedEnvironments: v.array(v.string()),
  })
);
type RestoreResult = Infer<typeof restoreResultValidator>;

export const restore = action({
  args: {
    token: v.string(),
    organization: organizationArg,
    projectSlug: v.string(),
    type: trashTypeValidator,
    id: v.string(),
  },
  returns: restoreResultValidator,
  handler: async (ctx, args): Promise<RestoreResult> => {
    const { token, ...rest } = args;
    const principal = await startWrite(ctx, token);
    return await ctx.runMutation(internal.features.api.oauthManage._restore, {
      ...rest,
      workosId: principal.workosId,
    });
  },
});

export const _restore = internalMutation({
  args: { ...projectArgs, type: trashTypeValidator, id: v.string() },
  returns: restoreResultValidator,
  handler: async (ctx, args): Promise<RestoreResult> => {
    const { user, project } = await resolveProject(ctx, args);
    // Only what the trash list shows this person can be restored by id.
    const item = (await restorableItems(ctx, user._id, project)).find(
      (row) => row.type === args.type && row.id === args.id
    );
    if (!item) {
      throw new ConvexError(
        `No ${args.type} with that id is in this project's trash`
      );
    }
    const restored: RestoreResult = {
      status: "restored",
      type: item.type,
      label: item.label,
    };
    if (item.type === "doc") {
      const docId = ctx.db.normalizeId("docs", item.id);
      if (!docId) throw new ConvexError("Document not found");
      await restoreDocCore(ctx, user._id, { docId });
      return restored;
    }
    const protectedEnvironments = protectedEnvironmentsIn(
      project,
      item.environments
    );
    if (protectedEnvironments.length > 0) {
      return await propose(ctx, user, project, protectedEnvironments, {
        resourceType: item.type,
        kind: "restore",
        targetId: item.id,
        label: item.label,
      });
    }
    const restoredBy = user._id;
    if (item.type === "variable") {
      const variableId = ctx.db.normalizeId("environmentVariables", item.id);
      if (variableId)
        await restoreVariableCore(ctx, { variableId, restoredBy });
    } else if (item.type === "file") {
      const fileId = ctx.db.normalizeId("projectFiles", item.id);
      if (fileId) await restoreFileCore(ctx, { fileId, restoredBy });
    } else {
      const accountId = ctx.db.normalizeId("projectAccounts", item.id);
      if (accountId) await restoreAccountCore(ctx, { accountId, restoredBy });
    }
    return restored;
  },
});

// ─── Change requests ─────────────────────────────────────────────────────────

export const cancelRequest = action({
  args: { token: v.string(), requestId: v.string() },
  returns: v.object({ label: v.string() }),
  handler: async (ctx, args): Promise<{ label: string }> => {
    const principal = await startWrite(ctx, args.token);
    return await ctx.runMutation(
      internal.features.api.oauthManage._cancelRequest,
      { workosId: principal.workosId, requestId: args.requestId }
    );
  },
});

/** Your own requests only. Reviewing someone else's stays with a person. */
export const _cancelRequest = internalMutation({
  args: { workosId: v.string(), requestId: v.string() },
  returns: v.object({ label: v.string() }),
  handler: async (ctx, args): Promise<{ label: string }> => {
    const user = await requireOAuthUser(ctx, args.workosId);
    const requestId = ctx.db.normalizeId("changeRequests", args.requestId);
    const request = requestId ? await ctx.db.get(requestId) : null;
    if (!request || request.requestedBy !== user._id) {
      throw new ConvexError("You have no change request with that id");
    }
    await requireMcpGate(ctx, request.organizationId);
    await cancelCore(ctx, user._id, { requestId: request._id });
    return { label: request.label };
  },
});
