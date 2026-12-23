import { v, ConvexError } from "convex/values";
import { action, type ActionCtx } from "../../_generated/server";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import {
  legacyOrgRoleValidator,
  legacyProjectRoleValidator,
  orgRoleValidator,
} from "../../lib/roleCompat";
import { roleLevel, ROLE_LEVEL } from "../../lib/authz";
import { pool, VAULT_POOL_WIDTH } from "../../lib/pool";
import { vaultCreate, vaultRead } from "../vault/vault";
import { computeValueHash, recordValueHash } from "../vault/hashes";
import {
  assertValidVariableFields,
  isValidVariableKey,
  environmentConflictMessage,
} from "./helpers";
import {
  PROTECTED_ENVIRONMENT_CODE,
  touchedEnvironments,
} from "../../lib/protection";
import { assertCanOverrideProtection } from "../changeRequests/override";

const sourceValidator = v.union(
  v.literal("web"),
  v.literal("cli"),
  v.literal("mcp"),
  v.literal("extension")
);

/** Resolve the caller's convex user _id from the verified JWT. Never an arg. */
async function requireCurrentUserId(ctx: ActionCtx): Promise<Id<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError(
      "Unauthenticated: no verified user identity on request"
    );
  }
  const user = await ctx.runQuery(
    internal.features.users.users._getByWorkosId,
    {
      workosId: identity.subject,
    }
  );
  if (!user) {
    throw new ConvexError("User not found");
  }
  return user._id;
}

/**
 * The payload lib/protection.ts throws. Rebuilt here because these actions
 * detect protection BEFORE the mutation runs, so no vault object is minted
 * for a write that was never going to land.
 */
function protectedEnvironmentError(environments: string[]) {
  const list = environments.join(", ");
  return {
    code: PROTECTED_ENVIRONMENT_CODE,
    message: `${list} ${environments.length === 1 ? "is a protected environment" : "are protected environments"}. Propose this change and a second person will apply it.`,
    environments,
  };
}

// Explicit result types. Actions here call ctx.runQuery/runMutation/runAction
// on `api`/`internal`; annotating each handler's return type breaks the
// circular type inference that otherwise poisons this whole module (TS7022/23).
type PulledVariable = {
  _id: string;
  key: string;
  value: string;
  description?: string;
  environments: string[];
  projectId: string;
  isSensitive: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  access: "read" | "write";
};

type PullResult = {
  variables: PulledVariable[];
  meta: {
    role: "admin" | "team_lead" | "member";
    projectRole: "manager" | "developer" | "viewer" | null;
    unifiedRole: string;
    assigned: boolean;
    grantOnly: boolean;
    environmentScope: string[] | null;
    hasWriteAccess: boolean;
    scopeRestricted: boolean;
    decryptionFailures?: string[];
    /** The read window, present only when the project overflowed it. */
    truncatedAt?: number;
    autoUnsyncOnClose?: boolean;
    /** Resolved capability map — capability-aware clients prefer this. */
    capabilities: Record<string, boolean>;
  };
};

type PushResult = {
  created: number;
  updated: number;
  deleted: number;
  total: number;
  skipped?: number;
  deniedKeys?: string[];
  /** Present only when the push targeted a protected environment. */
  requested?: Array<{ key: string; requestId: Id<"changeRequests"> }>;
  /** Keys pushed with a value different from the shared one: now own values. */
  overridden?: string[];
};

/**
 * Shared values reaching a project in one environment, keyed by variable
 * key, so a push or import can tell a copy of the shared value (skipped)
 * from a different one (written as an own value that overrides it).
 */
async function sharedValuesFor(
  ctx: ActionCtx,
  projectId: Id<"projects">,
  environment: string
): Promise<Map<string, string>> {
  const rows = await ctx.runQuery(
    internal.features.variables.queries._sharedForPush,
    { projectId, environment }
  );
  return new Map(rows.map((row) => [row.key, row.vaultRef]));
}

/** Does `value` equal the stored plaintext? By keyed hash when both exist. */
export async function matchesStored(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  value: string,
  vaultRef: string
): Promise<boolean> {
  const [mine, stored] = await Promise.all([
    computeValueHash(organizationId, value),
    ctx.runQuery(internal.features.vault.hashes._hashFor, { vaultRef }),
  ]);
  if (mine !== null && stored !== null) return mine === stored;
  return (await vaultRead(vaultRef).catch(() => null)) === value;
}

/**
 * Composed value read/write actions — Stage 3, Phase 2.
 *
 * These are the direct-to-Convex replacements for the surviving CLI/extension
 * vault HTTP routes (/api/cli/variables{,/bulk}, /api/cli/variable-requests,
 * /api/extension/variables). Secret VALUES now travel straight to Convex: each
 * action authenticates + authorizes (via runQuery to identity-verified queries),
 * then talks to WorkOS Vault through the internal vault primitive
 * (internal.features.vault.vault.*), and persists refs via the existing variable mutations.
 *
 * Why actions: only actions may perform the outbound WorkOS Vault fetch. Actions
 * have no ctx.db, so all DB access (authz, reads, writes) is delegated via
 * ctx.runQuery / ctx.runMutation, which propagate the caller's verified identity
 * to those functions.
 *
 * ZERO-DATA-LOSS: vaultRef strings are passed byte-for-byte between
 * internal.features.vault.vault.* and the variable mutations — never re-encoded. deleteSecret
 * semantics are honored by the mutations (soft-delete only), so no vault object
 * is ever orphaned.
 */

/**
 * True when a Convex mutation rejected the caller for authorization reasons
 * (e.g. a developer updating a variable they have no write grant on). Mirrors
 * the deleted route helper of the same name EXACTLY so per-key push failures are
 * classified identically (skipped/denied instead of aborting the whole push).
 */
function isAuthorizationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not authorized|insufficient permission|permission denied|forbidden|access is limited|no write (access|permission)/i.test(
    message
  );
}

const DECRYPTION_FAILED = "[DECRYPTION_FAILED]";

/**
 * Replaces GET /api/cli/variables AND GET /api/extension/variables.
 *
 * Lists the caller's accessible, in-scope variables with decrypted values
 * (skipped when metadataOnly), plus the legacy/unified role `meta` both routes
 * returned. Per-variable decrypt errors yield "[DECRYPTION_FAILED]" for that
 * variable (never fail the whole call) and are surfaced in meta.decryptionFailures.
 *
 * Shape note: this returns a canonical payload (each variable carries the full
 * `environments` array; meta carries both legacy and unified fields). The CLI's
 * listVariables() and the extension's getVariables() map it into the exact
 * shapes their commands already expect.
 *
 * Completeness: the underlying read is windowed, so `meta.truncatedAt` carries
 * the window whenever the project overflowed it and the tail was dropped. A
 * client that ignores the field silently injects a short secret set, which is
 * the failure this field exists to make visible.
 */
export const pullValues = action({
  args: {
    projectId: v.id("projects"),
    environment: v.optional(v.string()),
    metadataOnly: v.optional(v.boolean()),
  },
  returns: v.object({
    variables: v.array(
      v.object({
        _id: v.string(),
        key: v.string(),
        value: v.string(),
        description: v.optional(v.string()),
        environments: v.array(v.string()),
        projectId: v.string(),
        isSensitive: v.boolean(),
        version: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
        access: v.union(v.literal("read"), v.literal("write")),
      })
    ),
    meta: v.object({
      role: legacyOrgRoleValidator,
      projectRole: legacyProjectRoleValidator,
      unifiedRole: orgRoleValidator,
      assigned: v.boolean(),
      grantOnly: v.boolean(),
      environmentScope: v.union(v.array(v.string()), v.null()),
      hasWriteAccess: v.boolean(),
      scopeRestricted: v.boolean(),
      decryptionFailures: v.optional(v.array(v.string())),
      // The read window, present only when the project overflowed it and the
      // tail was dropped. Absent means the caller received every variable.
      // Optional so older clients that ignore it stay valid.
      truncatedAt: v.optional(v.number()),
      // Effective unsync-on-close for the caller (member override ??
      // project default ?? true; pro gate re-checked at read time).
      // Optional so older payload consumers stay valid.
      autoUnsyncOnClose: v.optional(v.boolean()),
      // Resolved capability map — capability-aware clients prefer this over
      // role-slug comparisons (custom registry roles).
      capabilities: v.record(v.string(), v.boolean()),
    }),
  }),
  handler: async (ctx, args): Promise<PullResult> => {
    const project = await ctx.runQuery(
      internal.features.projects.queries._getById,
      {
        projectId: args.projectId,
      }
    );
    if (!project) {
      throw new ConvexError("Project not found");
    }

    const membership = await ctx.runQuery(
      api.features.organizations.queries.getMembership,
      {
        organizationId: project.organizationId,
      }
    );
    if (!membership) {
      throw new ConvexError("You are not a member of this organization");
    }

    const { variables: rows, truncatedAt } = await ctx.runQuery(
      internal.features.variables.queries._listWithAccessCapped,
      {
        projectId: args.projectId,
      }
    );
    const legacy = await ctx.runQuery(
      api.features.auth.queries.resolveLegacyRoles,
      {
        projectId: args.projectId,
      }
    );
    const autoUnsyncOnClose: boolean = await ctx.runQuery(
      api.features.projects.queries.resolveUnsyncOnClose,
      {
        projectId: args.projectId,
      }
    );

    const environment = args.environment;
    const accessible = rows
      .filter((r) => r.hasAccess)
      .filter((r) => !environment || r.environments.includes(environment));

    const decryptionFailures: string[] = [];
    const variables = [] as Array<{
      _id: string;
      key: string;
      value: string;
      description?: string;
      environments: string[];
      projectId: string;
      isSensitive: boolean;
      version: number;
      createdAt: number;
      updatedAt: number;
      access: "read" | "write";
    }>;

    for (const r of accessible) {
      let value = "";
      if (!args.metadataOnly) {
        if (!r.vaultRef) {
          decryptionFailures.push(r.key);
          value = DECRYPTION_FAILED;
        } else {
          try {
            value = await ctx.runAction(
              internal.features.vault.vault.readSecret,
              {
                vaultRef: r.vaultRef,
              }
            );
          } catch {
            decryptionFailures.push(r.key);
            value = DECRYPTION_FAILED;
          }
        }
      }

      variables.push({
        _id: r._id,
        key: r.key,
        value,
        description: r.description,
        environments: r.environments,
        projectId: r.projectId,
        isSensitive: r.isSensitive,
        version: r.version,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        // listWithAccess maps a caller's blanket write to "admin"; collapse
        // that to "write" (grant-only rows are already "read"/"write").
        access:
          r.permission === "admin"
            ? "write"
            : (r.permission as "read" | "write"),
      });
    }

    // Audit trail: log an "export" access for every variable whose value the
    // caller actually received. Awaited-but-swallowed (allSettled) so a logging
    // failure never breaks the fetch. Skipped entirely in metadataOnly mode.
    // (IP / user-agent are unavailable off the HTTP request and are omitted.)
    if (!args.metadataOnly) {
      await Promise.allSettled(
        variables
          .filter((entry) => entry.value !== DECRYPTION_FAILED)
          .map((entry) =>
            ctx.runMutation(api.features.variables.mutations.logAccess, {
              variableId: entry._id as never,
              accessType: "export" as const,
              environment: environment || undefined,
            })
          )
      );
    }

    const roleHasBlanketWrite =
      legacy.capabilities["project.variables.update"] === true &&
      legacy.assigned;
    const hasWriteAccess =
      roleHasBlanketWrite ||
      variables.some((entry) => entry.access === "write");
    const scopeRestricted =
      legacy.capabilities["access.env_scoped"] === true &&
      legacy.assigned &&
      legacy.environmentScope !== null;

    return {
      variables,
      meta: {
        role: legacy.legacyRole,
        projectRole:
          legacy.legacyRole === "admin" ? null : legacy.legacyProjectRole,
        unifiedRole: legacy.role,
        assigned: legacy.assigned,
        grantOnly: legacy.grantOnly,
        environmentScope: legacy.environmentScope,
        hasWriteAccess,
        scopeRestricted,
        decryptionFailures:
          decryptionFailures.length > 0 ? decryptionFailures : undefined,
        truncatedAt,
        autoUnsyncOnClose,
        capabilities: legacy.capabilities,
      },
    };
  },
});

/**
 * Replaces POST /api/cli/variables (single create). Encrypts the value into
 * WorkOS Vault, then creates the variable with the returned ref. Authorization
 * mirrors the route: assigned developers+ may create; grant-only / unassigned
 * users are blocked (the create mutation is the final authorization authority).
 */
export const createWithValue = action({
  args: {
    projectId: v.id("projects"),
    key: v.string(),
    value: v.string(),
    environments: v.array(v.string()),
    isSensitive: v.optional(v.boolean()),
    description: v.optional(v.string()),
    rotationFrequencyDays: v.optional(v.number()),
    tagIds: v.optional(v.array(v.id("variableTags"))),
    override: v.optional(v.boolean()),
    source: v.optional(sourceValidator),
  },
  returns: v.union(
    v.object({ _id: v.id("environmentVariables") }),
    v.object({
      requested: v.literal(true),
      requestId: v.id("changeRequests"),
    })
  ),
  handler: async (
    ctx,
    args
  ): Promise<
    | { _id: Id<"environmentVariables"> }
    | { requested: true; requestId: Id<"changeRequests"> }
  > => {
    const project = await ctx.runQuery(
      internal.features.projects.queries._getById,
      {
        projectId: args.projectId,
      }
    );
    if (!project) {
      throw new ConvexError("Project not found");
    }

    const membership = await ctx.runQuery(
      api.features.organizations.queries.getMembership,
      {
        organizationId: project.organizationId,
      }
    );
    if (!membership) {
      throw new ConvexError("You are not a member of this organization");
    }

    const legacy = await ctx.runQuery(
      api.features.auth.queries.resolveLegacyRoles,
      {
        projectId: args.projectId,
      }
    );
    if (!legacy.assigned) {
      if (legacy.grantOnly) {
        throw new ConvexError(
          "You have Viewer access to this project. Variable creation is not allowed."
        );
      }
      throw new ConvexError(
        "You are not assigned to this project. Variable creation is not allowed."
      );
    }

    // Reject environment clashes BEFORE writing the value to the vault — the
    // create mutation re-checks (race-safe backstop), but failing only there
    // left an orphaned vault secret behind for every clash. Same key across
    // DISJOINT environments is legal (per-environment uniqueness).
    const envClashes = await ctx.runQuery(
      internal.features.variables.queries.getEnvironmentConflictsInternal,
      {
        projectId: args.projectId,
        key: args.key,
        environments: args.environments,
      }
    );
    if (envClashes.length > 0) {
      throw new ConvexError(environmentConflictMessage(args.key, envClashes));
    }

    // Protection is resolved before the vault write so a proposal and a
    // direct create mint exactly one object either way.
    const protectedEnvs: string[] = await ctx.runQuery(
      internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
      { projectId: args.projectId, environments: args.environments }
    );
    const needsRequest = protectedEnvs.length > 0 && args.override !== true;
    if (protectedEnvs.length > 0 && !needsRequest) {
      await assertCanOverrideProtection(
        ctx,
        await requireCurrentUserId(ctx),
        args.projectId
      );
    }

    // The create mutation validates these too, but a staged request never
    // reaches it: an invalid key, rotation window or tag would only fail at
    // approval time, with the secret already minted.
    assertValidVariableFields({ key: args.key, description: args.description });
    await ctx.runQuery(
      internal.features.variables.queries.validateCreateFieldsInternal,
      {
        projectId: args.projectId,
        rotationFrequencyDays: args.rotationFrequencyDays,
        tagIds: args.tagIds,
      }
    );

    const vault = await ctx.runAction(
      internal.features.vault.vault.createSecret,
      {
        name: args.key,
        value: args.value,
        organizationId: project.organizationId,
        projectId: args.projectId,
      }
    );

    if (needsRequest) {
      try {
        const requestId: Id<"changeRequests"> = await ctx.runMutation(
          internal.features.changeRequests.mutations.createStaged,
          {
            projectId: args.projectId,
            resourceType: "variable",
            kind: "create",
            environments: args.environments,
            payload: JSON.stringify({
              key: args.key,
              description: args.description,
              environments: args.environments,
              isSensitive: args.isSensitive ?? false,
              rotationFrequencyDays: args.rotationFrequencyDays,
              tagIds: args.tagIds,
            }),
            vaultRef: vault.id,
            label: args.key,
            source: args.source ?? "web",
          }
        );
        return { requested: true as const, requestId };
      } catch (error) {
        await ctx
          .runAction(internal.features.vault.vault.deleteSecret, {
            vaultRef: vault.id,
          })
          .catch(() => {});
        throw error;
      }
    }

    let variableId: Id<"environmentVariables">;
    try {
      variableId = await ctx.runMutation(
        api.features.variables.mutations.create,
        {
          key: args.key,
          vaultRef: vault.id,
          description: args.description,
          environments: args.environments,
          projectId: args.projectId,
          isSensitive: args.isSensitive ?? false,
          rotationFrequencyDays: args.rotationFrequencyDays,
          tagIds: args.tagIds,
          override: args.override,
        }
      );
    } catch (error) {
      // The DB row never materialized — don't leave the secret orphaned.
      await ctx
        .runAction(internal.features.vault.vault.deleteSecret, {
          vaultRef: vault.id,
        })
        .catch(() => {});
      throw error;
    }

    return { _id: variableId };
  },
});

/**
 * Replaces POST /api/cli/variables/bulk (push). Diffs the pushed variables
 * against the project's existing ones for the environment: reads each existing
 * value to compare, re-encrypts + updates only on change, creates new keys,
 * and in mode="replace" removes keys that were not pushed. Per-key authorization
 * failures (a developer without write on a specific variable) are counted as
 * skipped/denied instead of aborting the whole push — exactly like the route.
 */
export const pushBulk = action({
  args: {
    projectId: v.id("projects"),
    environment: v.string(),
    variables: v.array(
      v.object({
        key: v.string(),
        value: v.string(),
        description: v.optional(v.string()),
        isSensitive: v.optional(v.boolean()),
      })
    ),
    mode: v.optional(v.union(v.literal("merge"), v.literal("replace"))),
    // Opt in to proposing changes when the environment is protected. Without
    // it a protected push is refused before any vault write.
    request: v.optional(v.boolean()),
  },
  returns: v.object({
    created: v.number(),
    updated: v.number(),
    deleted: v.number(),
    total: v.number(),
    skipped: v.optional(v.number()),
    deniedKeys: v.optional(v.array(v.string())),
    requested: v.optional(
      v.array(v.object({ key: v.string(), requestId: v.id("changeRequests") }))
    ),
    overridden: v.optional(v.array(v.string())),
  }),
  handler: async (ctx, args): Promise<PushResult> => {
    const mode = args.mode ?? "merge";

    const project = await ctx.runQuery(
      internal.features.projects.queries._getById,
      {
        projectId: args.projectId,
      }
    );
    if (!project) {
      throw new ConvexError("Project not found");
    }

    const membership = await ctx.runQuery(
      api.features.organizations.queries.getMembership,
      {
        organizationId: project.organizationId,
      }
    );
    if (!membership) {
      throw new ConvexError("You are not a member of this organization");
    }

    const legacy = await ctx.runQuery(
      api.features.auth.queries.resolveLegacyRoles,
      {
        projectId: args.projectId,
      }
    );
    if (!legacy.assigned) {
      if (legacy.grantOnly) {
        throw new ConvexError(
          "You have Viewer access to this project. Push is not allowed."
        );
      }
      throw new ConvexError(
        "You are not assigned to this project. Push is not allowed."
      );
    }

    const existingVariables = await ctx.runQuery(
      api.features.variables.queries.listByProject,
      {
        projectId: args.projectId,
        environment: args.environment,
      }
    );
    const existingByKey = new Map(existingVariables.map((v2) => [v2.key, v2]));
    const sharedByKey = await sharedValuesFor(
      ctx,
      args.projectId,
      args.environment
    );

    // A variable reached through `environment` may span others too, and a
    // replace-mode push deletes the keys it did not send. Protection is
    // resolved over that whole touched set, before any vault write — the
    // per-variable check inside the mutations would otherwise abort the push
    // mid-flight with a freshly minted secret orphaned.
    const pushedKeys = new Set(args.variables.map((entry) => entry.key));
    const touched = new Set<string>([args.environment]);
    for (const [key, existing] of existingByKey) {
      if (mode !== "replace" && !pushedKeys.has(key)) continue;
      for (const environment of existing.environments) touched.add(environment);
    }

    const protectedEnvs: string[] = await ctx.runQuery(
      internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
      { projectId: args.projectId, environments: [...touched] }
    );
    if (protectedEnvs.length > 0 && args.request !== true) {
      throw new ConvexError(protectedEnvironmentError(protectedEnvs));
    }

    if (protectedEnvs.length > 0) {
      assertNoProtectedDeletions(mode, existingByKey, pushedKeys);
      return proposeChanges(ctx, {
        projectId: args.projectId,
        environment: args.environment,
        organizationId: project.organizationId,
        entries: args.variables,
        existingByKey,
        sharedByKey,
        source: "cli",
      });
    }

    let created = 0;
    let updated = 0;
    let deleted = 0;
    let skipped = 0;
    const deniedKeys: string[] = [];
    const overridden: string[] = [];
    /**
     * New variables, written as ONE batch after the loop. Creating them one
     * mutation at a time charges variableCreate per row against a bucket of
     * 30, so a push of more than 30 new keys failed partway through.
     * Authorization for a create is project-wide rather than per key, so
     * batching cannot swallow a per-key denial the loop would have caught.
     */
    const pendingCreates: Array<{
      key: string;
      vaultRef: string;
      description?: string;
      environments: string[];
      isSensitive: boolean;
    }> = [];

    for (const variable of args.variables) {
      // Validate key format (invalid keys are skipped, not denied).
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable.key)) {
        skipped++;
        continue;
      }

      const existing = existingByKey.get(variable.key);

      try {
        if (existing) {
          // Compare against the current decrypted value; only touch vault +
          // Convex when the value actually changed.
          const currentValue = await ctx.runAction(
            internal.features.vault.vault.readSecret,
            {
              vaultRef: existing.vaultRef,
            }
          );

          if (currentValue !== variable.value) {
            const vault = await ctx.runAction(
              internal.features.vault.vault.createSecret,
              {
                name: variable.key,
                value: variable.value,
                organizationId: project.organizationId,
                projectId: args.projectId,
              }
            );

            await ctx.runMutation(api.features.variables.mutations.update, {
              variableId: existing._id,
              vaultRef: vault.id,
              description: variable.description,
              isSensitive: variable.isSensitive,
              changeReason: "Updated via CLI push",
            });

            updated++;
          } else {
            // Value unchanged, but metadata may have changed — apply a
            // metadata-only update (no new vault version) so a push that only
            // edits the description / sensitivity isn't silently dropped. Only
            // fields the caller actually sent that differ are treated as changes.
            const descChanged =
              variable.description !== undefined &&
              variable.description !== existing.description;
            const sensChanged =
              variable.isSensitive !== undefined &&
              variable.isSensitive !== existing.isSensitive;
            if (descChanged || sensChanged) {
              await ctx.runMutation(api.features.variables.mutations.update, {
                variableId: existing._id,
                description: variable.description,
                isSensitive: variable.isSensitive,
                changeReason: "Updated via CLI push (metadata)",
              });
              updated++;
            }
          }
        } else {
          // The project already reads this key from a shared variable: the
          // same value needs no copy, a different one becomes an own value.
          const sharedRef = sharedByKey.get(variable.key);
          if (sharedRef !== undefined) {
            if (
              await matchesStored(
                ctx,
                project.organizationId,
                variable.value,
                sharedRef
              )
            ) {
              continue;
            }
            overridden.push(variable.key);
          }

          const vault = await ctx.runAction(
            internal.features.vault.vault.createSecret,
            {
              name: variable.key,
              value: variable.value,
              organizationId: project.organizationId,
              projectId: args.projectId,
            }
          );

          // Deferred, not written here: see the batch flush below.
          pendingCreates.push({
            key: variable.key,
            vaultRef: vault.id,
            description: variable.description,
            environments: [args.environment],
            isSensitive: variable.isSensitive ?? false,
          });
        }
      } catch (error) {
        // Variables the caller lacks write access to are skipped rather than
        // failing the whole push. Other errors still abort.
        if (!isAuthorizationError(error)) {
          throw error;
        }
        skipped++;
        deniedKeys.push(variable.key);
      }

      if (existing) {
        // Mark processed so replace-mode does not try to delete it afterwards.
        existingByKey.delete(variable.key);
      }
    }

    // Flush the new variables as one batch, with one rate-limit reservation
    // covering all of them. Runs before replace-mode deletion so a refused
    // batch cannot leave the project emptied of the keys it was meant to gain.
    if (pendingCreates.length > 0) {
      const createdBy = await ctx.runMutation(
        internal.features.variables.mutations.reserveBatchCreate,
        { projectId: args.projectId, count: pendingCreates.length }
      );
      await ctx.runMutation(internal.features.variables.mutations.createMany, {
        projectId: args.projectId,
        createdBy,
        variables: pendingCreates,
      });
      created += pendingCreates.length;
    }

    if (mode === "replace") {
      for (const [key, variable] of existingByKey) {
        try {
          await ctx.runMutation(api.features.variables.mutations.remove, {
            variableId: variable._id,
          });
          deleted++;
        } catch (error) {
          if (!isAuthorizationError(error)) {
            throw error;
          }
          skipped++;
          deniedKeys.push(key);
        }
      }
    }

    return {
      created,
      updated,
      deleted,
      total: args.variables.length,
      ...(skipped > 0 ? { skipped } : {}),
      ...(deniedKeys.length > 0 ? { deniedKeys } : {}),
      ...(overridden.length > 0 ? { overridden } : {}),
    };
  },
});

/**
 * Protected-environment write path for the bulk actions: every changed or
 * new key becomes one change request instead of a write. Deletions are never
 * proposed (replace mode only removes on the direct path), and the first
 * refusal — typically the per-requester pending cap — stops the loop so the
 * caller gets a partial, honest result rather than a tail of failures.
 */
/**
 * Replace mode deletes the keys the caller did not send, and proposeChanges
 * only proposes the ones they did. Rather than silently keeping those
 * variables while reporting success, refuse the whole operation.
 */
function assertNoProtectedDeletions(
  mode: "merge" | "replace",
  existingByKey: ReadonlyMap<string, unknown>,
  submittedKeys: Set<string>
): void {
  if (mode !== "replace") return;
  const remoteOnly = [...existingByKey.keys()].filter(
    (key) => !submittedKeys.has(key)
  );
  if (remoteOnly.length === 0) return;
  throw new ConvexError(
    `Replace mode would delete ${remoteOnly.length} variable(s) in a protected environment (${remoteOnly.join(", ")}). Propose each deletion individually, or use merge mode.`
  );
}

type ExistingVariable = {
  _id: Id<"environmentVariables">;
  vaultRef: string;
  version: number;
  environments: string[];
  description?: string;
  isSensitive: boolean;
};

async function proposeChanges(
  ctx: ActionCtx,
  args: {
    projectId: Id<"projects">;
    environment: string;
    organizationId: Id<"organizations">;
    entries: Array<{
      key: string;
      value: string;
      description?: string;
      isSensitive?: boolean;
    }>;
    existingByKey: Map<string, ExistingVariable>;
    sharedByKey: Map<string, string>;
    source: "web" | "cli" | "mcp" | "extension";
  }
): Promise<PushResult> {
  const requested: Array<{ key: string; requestId: Id<"changeRequests"> }> = [];
  const deniedKeys: string[] = [];
  let skipped = 0;

  for (const entry of args.entries) {
    if (!isValidVariableKey(entry.key)) {
      skipped++;
      continue;
    }

    const existing = args.existingByKey.get(entry.key);
    if (existing) {
      const currentValue = await ctx.runAction(
        internal.features.vault.vault.readSecret,
        { vaultRef: existing.vaultRef }
      );
      const descChanged =
        entry.description !== undefined &&
        entry.description !== existing.description;
      const sensChanged =
        entry.isSensitive !== undefined &&
        entry.isSensitive !== existing.isSensitive;
      if (currentValue === entry.value && !descChanged && !sensChanged) {
        continue;
      }
    } else {
      const sharedRef = args.sharedByKey.get(entry.key);
      if (
        sharedRef !== undefined &&
        (await matchesStored(ctx, args.organizationId, entry.value, sharedRef))
      ) {
        continue;
      }
    }

    const vault = await ctx.runAction(
      internal.features.vault.vault.createSecret,
      {
        name: entry.key,
        value: entry.value,
        organizationId: args.organizationId,
        projectId: args.projectId,
      }
    );

    try {
      const requestId: Id<"changeRequests"> = await ctx.runMutation(
        internal.features.changeRequests.mutations.createStaged,
        {
          projectId: args.projectId,
          resourceType: "variable",
          kind: existing ? "update" : "create",
          targetId: existing?._id,
          environments: existing ? existing.environments : [args.environment],
          payload: JSON.stringify(
            existing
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
          vaultRef: vault.id,
          label: entry.key,
          reason: "Proposed from a bulk write to a protected environment",
          source: args.source,
        }
      );
      requested.push({ key: entry.key, requestId });
    } catch {
      await ctx
        .runAction(internal.features.vault.vault.deleteSecret, {
          vaultRef: vault.id,
        })
        .catch(() => {});
      deniedKeys.push(entry.key);
      skipped++;
      break;
    }
  }

  return {
    created: 0,
    updated: 0,
    deleted: 0,
    total: args.entries.length,
    ...(skipped > 0 ? { skipped } : {}),
    ...(deniedKeys.length > 0 ? { deniedKeys } : {}),
    requested,
  };
}

/**
 * Replaces the WorkOS Vault write path of PATCH /api/variables/[id].
 *
 * When a value is supplied, a NEW vault object is minted (the old ref stays
 * referenced by earlier variableVersions rows, which is what makes rollback
 * restore the previous value — never overwrite in place). The variable mutation
 * is the write-authorization authority; if it rejects, the freshly minted vault
 * object is referenced by nothing, so it is best-effort deleted to avoid a leak
 * — byte-for-byte the same orphan-cleanup ordering the route used.
 *
 * ZERO-DATA-LOSS: deleteSecret is only reached when the mutation threw (so no
 * Convex row ever points at the new ref); the existing ref is never touched.
 */
export const updateWithValue = action({
  args: {
    variableId: v.id("environmentVariables"),
    value: v.optional(v.string()),
    description: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
    isSensitive: v.optional(v.boolean()),
    changeReason: v.optional(v.string()),
    rotationFrequencyDays: v.optional(v.number()),
    tagIds: v.optional(v.array(v.id("variableTags"))),
    override: v.optional(v.boolean()),
    source: v.optional(sourceValidator),
    // The version the editor opened; a newer row refuses the write.
    expectedVersion: v.optional(v.number()),
  },
  returns: v.union(
    v.object({ _id: v.id("environmentVariables") }),
    v.object({
      requested: v.literal(true),
      requestId: v.id("changeRequests"),
    })
  ),
  handler: async (
    ctx,
    args
  ): Promise<
    | { _id: Id<"environmentVariables"> }
    | { requested: true; requestId: Id<"changeRequests"> }
  > => {
    // Fine-grained write authorization lives in the update mutation, but
    // don't let anonymous callers mint vault objects first: require a
    // verified identity before any vault write.
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new ConvexError(
        "Unauthenticated: no verified user identity on request"
      );
    }

    // The variable is loaded unconditionally now: resolving protection needs
    // its current environments and version, not just its key.
    const variable = await ctx.runQuery(
      internal.features.variables.queries._getById,
      {
        variableId: args.variableId,
      }
    );
    if (!variable) {
      throw new ConvexError("Variable not found");
    }
    // A stale edit is refused before anything is minted, and only after the
    // caller is authorized (the refusal names the key).
    if (args.expectedVersion !== undefined) {
      await ctx.runQuery(
        internal.features.variables.queries._assertEditableAt,
        { variableId: args.variableId, expectedVersion: args.expectedVersion }
      );
    }
    const project = await ctx.runQuery(
      internal.features.projects.queries._getById,
      {
        projectId: variable.projectId,
      }
    );
    if (!project) {
      throw new ConvexError("Project not found");
    }

    const protectedEnvs: string[] = await ctx.runQuery(
      internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
      {
        projectId: variable.projectId,
        variableId: args.variableId,
        environments: args.environments,
      }
    );
    const needsRequest = protectedEnvs.length > 0 && args.override !== true;
    if (protectedEnvs.length > 0 && !needsRequest) {
      await assertCanOverrideProtection(
        ctx,
        await requireCurrentUserId(ctx),
        variable.projectId
      );
    }

    let vaultRef: string | undefined;

    // Mint a new vault object only when the value is actually changing.
    if (args.value !== undefined) {
      const vault = await ctx.runAction(
        internal.features.vault.vault.createSecret,
        {
          name: variable.key,
          value: args.value,
          organizationId: project.organizationId,
          projectId: variable.projectId,
        }
      );
      vaultRef = vault.id;
    }

    if (needsRequest) {
      try {
        const requestId: Id<"changeRequests"> = await ctx.runMutation(
          internal.features.changeRequests.mutations.createStaged,
          {
            projectId: variable.projectId,
            resourceType: "variable",
            kind: "update",
            targetId: args.variableId,
            environments: touchedEnvironments(
              variable.environments,
              args.environments
            ),
            payload: JSON.stringify({
              description: args.description,
              environments: args.environments,
              isSensitive: args.isSensitive,
              rotationFrequencyDays: args.rotationFrequencyDays,
              tagIds: args.tagIds,
            }),
            vaultRef,
            label: variable.key,
            reason: args.changeReason,
            source: args.source ?? "web",
            expectedVersion: args.expectedVersion,
          }
        );
        return { requested: true as const, requestId };
      } catch (error) {
        if (vaultRef) {
          await ctx
            .runAction(internal.features.vault.vault.deleteSecret, { vaultRef })
            .catch(() => {});
        }
        throw error;
      }
    }

    try {
      await ctx.runMutation(api.features.variables.mutations.update, {
        variableId: args.variableId,
        vaultRef,
        description: args.description,
        environments: args.environments,
        isSensitive: args.isSensitive,
        changeReason: args.changeReason,
        rotationFrequencyDays: args.rotationFrequencyDays,
        tagIds: args.tagIds,
        override: args.override,
        expectedVersion: args.expectedVersion,
      });
    } catch (mutationError) {
      // The mutation performs write authorization + validation. On rejection
      // the newly minted vault object is unreferenced and would leak forever.
      if (vaultRef) {
        try {
          await ctx.runAction(internal.features.vault.vault.deleteSecret, {
            vaultRef,
          });
        } catch {
          // Best-effort — vaultGc reconciles any straggler.
        }
      }
      throw mutationError;
    }

    return { _id: args.variableId };
  },
});

/**
 * Replaces the WorkOS Vault read path of GET /api/projects/[id]/export.
 *
 * Lists the caller's accessible, in-scope variables and decrypts each value.
 * Per-variable decrypt errors yield "[DECRYPTION_FAILED]" (never fail the whole
 * export). Returns key/value pairs; the route serializes them into the chosen
 * format. Authorization is enforced by listWithAccess (identity-verified — it
 * only returns a vaultRef for entries the caller may read).
 *
 * Refuses a windowed read rather than handing back a short file: an export
 * that silently drops its tail is downloaded, committed, and deployed as if
 * it were complete.
 */
export const exportValues = action({
  args: {
    projectId: v.id("projects"),
    environment: v.optional(v.string()),
  },
  returns: v.object({
    values: v.array(v.object({ key: v.string(), value: v.string() })),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{ values: Array<{ key: string; value: string }> }> => {
    const { variables: rows, truncatedAt } = await ctx.runQuery(
      internal.features.variables.queries._listWithAccessCapped,
      {
        projectId: args.projectId,
      }
    );
    if (truncatedAt !== undefined) {
      throw new ConvexError(
        `Project has more than ${truncatedAt} active variables, refusing a partial export. Contact support to raise the limit.`
      );
    }

    const environment = args.environment;
    const accessible = rows
      .filter((r) => r.hasAccess)
      .filter((r) => !environment || r.environments.includes(environment));

    // Pooled, not sequential: one export of a large project used to be one
    // Convex action execution PER variable, run one at a time. The plain
    // vaultRead runs in this process, so the whole fan-out is one execution
    // with VAULT_POOL_WIDTH decrypts in flight and the next starting the
    // moment a slot frees.
    const values = await pool(accessible, VAULT_POOL_WIDTH, async (r) => {
      if (!r.vaultRef) return { key: r.key, value: "" };
      try {
        const value = await vaultRead(r.vaultRef);
        return { key: r.key, value: value || "" };
      } catch {
        // Per-variable failure is reported in the payload rather than
        // aborting the export, exactly as before.
        return { key: r.key, value: DECRYPTION_FAILED };
      }
    });

    return { values };
  },
});

/**
 * Replaces the WorkOS Vault write path of POST /api/projects/[id]/import.
 *
 * Two behaviours, chosen server-side from the caller's role (NOT a client flag,
 * so the decrypt-to-diff direct path can never be reached by a developer):
 *  - team_lead+ (canWriteDirectly): diff against existing values, re-encrypt +
 *    update changed keys, create new keys, and in replace-mode remove keys not
 *    present. Any mutation error aborts (mirrors the route).
 *  - developer: encrypt each proposed value and file a variable request; per-key
 *    errors are swallowed as skipped (mirrors the route).
 *
 * ZERO-DATA-LOSS: refs pass byte-for-byte to the mutations; removals go through
 * variables.remove (soft-delete only — no vault object is purged here).
 */
export const importValues = action({
  args: {
    projectId: v.id("projects"),
    environment: v.string(),
    mode: v.union(v.literal("merge"), v.literal("replace")),
    changeReason: v.optional(v.string()),
    entries: v.array(v.object({ key: v.string(), value: v.string() })),
    // Opt in to proposing changes when the environment is protected.
    request: v.optional(v.boolean()),
  },
  returns: v.object({
    path: v.union(v.literal("direct"), v.literal("requests")),
    created: v.number(),
    updated: v.number(),
    deleted: v.number(),
    requested: v.number(),
    skipped: v.number(),
    overridden: v.optional(v.array(v.string())),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    path: "direct" | "requests";
    created: number;
    updated: number;
    deleted: number;
    requested: number;
    skipped: number;
    overridden?: string[];
  }> => {
    const project = await ctx.runQuery(
      internal.features.projects.queries._getById,
      {
        projectId: args.projectId,
      }
    );
    if (!project) {
      throw new ConvexError("Project not found");
    }

    const membership = await ctx.runQuery(
      api.features.organizations.queries.getMembership,
      {
        organizationId: project.organizationId,
      }
    );
    if (!membership) {
      throw new ConvexError("You are not a member of this organization");
    }

    // Route by capability, not level: blanket-write roles import directly;
    // request-capable roles go through the request flow; everything else is
    // rejected before any vault write. Per-key enforcement still happens in
    // the mutations either way.
    const importLegacy = await ctx.runQuery(
      api.features.auth.queries.resolveLegacyRoles,
      { projectId: args.projectId }
    );
    // Capabilities come from the org-role profile and are NOT
    // assignment-aware — without this gate an unassigned team lead could
    // import into (and diff against) a project they cannot even see.
    // `assigned` is already true for roles that bypass assignment (owners).
    if (!importLegacy.assigned) {
      throw new ConvexError(
        "You do not have permission to import variables into this project."
      );
    }
    const canWriteDirectly =
      importLegacy.capabilities["project.variables.update"] === true;
    if (
      !canWriteDirectly &&
      importLegacy.capabilities["project.requests.submit"] !== true
    ) {
      throw new ConvexError(
        "You do not have permission to import variables into this project."
      );
    }

    let created = 0;
    let updated = 0;
    let deleted = 0;
    let requested = 0;
    let skipped = 0;

    // A dotenv file can carry a key the backend will not accept (leading
    // digit, punctuation). Drop those here and count them as skipped rather
    // than letting createCore's throw abort an otherwise-good import — the
    // same skip-do-not-fail contract pushBulk has always had.
    const entries = args.entries.filter((e) => {
      if (isValidVariableKey(e.key)) return true;
      skipped++;
      return false;
    });

    // Developer path: file a variable request per proposed key. Per-key errors
    // are swallowed (skipped), exactly like the route.
    if (!canWriteDirectly) {
      // Encrypt everything first, pooled. The per-key catch lives inside the
      // pooled fn rather than around it: one bad key must not abort the rest,
      // which is what a bare rejection would do.
      const minted = await pool(
        entries,
        VAULT_POOL_WIDTH,
        async (entry) => {
          try {
            const vault = await vaultCreate({
              name: entry.key,
              value: entry.value,
              organizationId: project.organizationId,
              projectId: args.projectId,
            });
            await recordValueHash(ctx, {
              organizationId: project.organizationId,
              vaultRef: vault.id,
              value: entry.value,
            });
            return { ok: true as const, key: entry.key, vaultRef: vault.id };
          } catch {
            return { ok: false as const };
          }
        },
        // A project whose vault context has never been written to would race
        // its own key derivation if the whole batch went out at once.
        { serialFirst: true }
      );

      for (const item of minted) {
        if (!item.ok) {
          skipped++;
          continue;
        }
        try {
          await ctx.runMutation(
            api.features.variables.requests.mutations.create,
            {
              key: item.key,
              vaultRef: item.vaultRef,
              environments: [args.environment],
              projectId: args.projectId,
              isSensitive: false,
            }
          );
          requested++;
        } catch {
          skipped++;
        }
      }
      return {
        path: "requests",
        created,
        updated,
        deleted,
        requested,
        skipped,
      };
    }

    // Direct path (team_lead+): diff against the environment's existing values.
    const existing = await ctx.runQuery(
      api.features.variables.queries.listByProject,
      {
        projectId: args.projectId,
        environment: args.environment,
      }
    );
    const existingByKey = new Map(existing.map((e) => [e.key, e]));
    const sharedByKey = await sharedValuesFor(
      ctx,
      args.projectId,
      args.environment
    );

    // Protected environment: the direct path is closed. Each changed or new
    // key becomes a change request instead (opt-in), and replace-mode
    // deletions are not proposed. Protection covers every environment the
    // touched variables span, not just the one being imported into.
    const importedKeys = new Set(entries.map((entry) => entry.key));
    const touched = new Set<string>([args.environment]);
    for (const [key, row] of existingByKey) {
      if (args.mode !== "replace" && !importedKeys.has(key)) continue;
      for (const environment of row.environments) touched.add(environment);
    }
    const protectedEnvs: string[] = await ctx.runQuery(
      internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
      { projectId: args.projectId, environments: [...touched] }
    );
    if (protectedEnvs.length > 0) {
      if (args.request !== true) {
        throw new ConvexError(protectedEnvironmentError(protectedEnvs));
      }
      assertNoProtectedDeletions(args.mode, existingByKey, importedKeys);
      const proposed = await proposeChanges(ctx, {
        projectId: args.projectId,
        environment: args.environment,
        organizationId: project.organizationId,
        entries,
        existingByKey,
        sharedByKey,
        source: "web",
      });
      return {
        path: "requests",
        created: 0,
        updated: 0,
        deleted: 0,
        requested: proposed.requested?.length ?? 0,
        skipped: skipped + (proposed.skipped ?? 0),
      };
    }

    // Two phases. All the vault work (the slow part) happens first, pooled;
    // the mutations that follow are cheap DB writes. Interleaving them the way
    // this used to meant every decrypt-compare-encrypt round trip blocked the
    // next entry from even starting.
    type ImportOp =
      | {
          kind: "update";
          variableId: Id<"environmentVariables">;
          vaultRef: string;
        }
      | { kind: "create"; key: string; vaultRef: string; overrides: boolean }
      | { kind: "unchanged" };

    const ops = await pool(
      entries,
      VAULT_POOL_WIDTH,
      async (entry): Promise<ImportOp> => {
        const current = existingByKey.get(entry.key);
        if (current) {
          const currentValue = await vaultRead(current.vaultRef);
          if (currentValue === entry.value) return { kind: "unchanged" };
          const vault = await vaultCreate({
            name: entry.key,
            value: entry.value,
            organizationId: project.organizationId,
            projectId: args.projectId,
          });
          await recordValueHash(ctx, {
            organizationId: project.organizationId,
            vaultRef: vault.id,
            value: entry.value,
          });
          return {
            kind: "update",
            variableId: current._id,
            vaultRef: vault.id,
          };
        }
        // Same value as the shared one reaching this project: no copy.
        const sharedRef = sharedByKey.get(entry.key);
        if (
          sharedRef !== undefined &&
          (await matchesStored(
            ctx,
            project.organizationId,
            entry.value,
            sharedRef
          ))
        ) {
          return { kind: "unchanged" };
        }
        const vault = await vaultCreate({
          name: entry.key,
          value: entry.value,
          organizationId: project.organizationId,
          projectId: args.projectId,
        });
        await recordValueHash(ctx, {
          organizationId: project.organizationId,
          vaultRef: vault.id,
          value: entry.value,
        });
        return {
          kind: "create",
          key: entry.key,
          vaultRef: vault.id,
          overrides: sharedRef !== undefined,
        };
      },
      // Same cold-context risk as above: an import into an empty project is
      // the first write for that key_context.
      { serialFirst: true }
    );

    // Every key the import mentioned is accounted for, so replace-mode only
    // removes what was genuinely absent from the file. Deleting a key the map
    // never had is a no-op, which is why this does not need the branch the
    // interleaved version had.
    for (const entry of entries) existingByKey.delete(entry.key);

    // Creates go out as ONE batch. Calling the per-variable create mutation in
    // a loop charges variableCreate once per row, and that bucket holds 30, so
    // a 48-variable import used to fail from the 31st key on while the first
    // 30 landed. One reserve plus one transaction also means the import cannot
    // leave the project half-populated.
    const creates = ops.flatMap((op) =>
      op.kind === "create"
        ? [
            {
              key: op.key,
              vaultRef: op.vaultRef,
              environments: [args.environment],
              isSensitive: false,
            },
          ]
        : []
    );

    const createdBy = await ctx.runMutation(
      internal.features.variables.mutations.reserveBatchCreate,
      { projectId: args.projectId, count: creates.length }
    );

    if (creates.length > 0) {
      await ctx.runMutation(internal.features.variables.mutations.createMany, {
        projectId: args.projectId,
        createdBy,
        variables: creates,
      });
      created += creates.length;
    }

    for (const op of ops) {
      if (op.kind !== "update") continue;
      await ctx.runMutation(api.features.variables.mutations.update, {
        variableId: op.variableId,
        vaultRef: op.vaultRef,
        changeReason: args.changeReason,
      });
      updated++;
    }

    if (args.mode === "replace") {
      for (const [, variable] of existingByKey) {
        await ctx.runMutation(api.features.variables.mutations.remove, {
          variableId: variable._id,
        });
        deleted++;
      }
    }

    const overridden = ops.flatMap((op) =>
      op.kind === "create" && op.overrides ? [op.key] : []
    );
    return {
      path: "direct",
      created,
      updated,
      deleted,
      requested,
      skipped,
      ...(overridden.length > 0 ? { overridden } : {}),
    };
  },
});
