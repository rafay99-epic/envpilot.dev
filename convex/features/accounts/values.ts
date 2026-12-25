import { ConvexError } from "convex/values";
import { v, type ObjectType } from "convex/values";
import { action } from "../../_generated/server";
import type { ActionCtx } from "../../_generated/server";
import { api, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { touchedEnvironments } from "../../lib/protection";
import { assertCanOverrideProtection } from "../changeRequests/override";

const sourceValidator = v.union(
  v.literal("web"),
  v.literal("cli"),
  v.literal("mcp"),
  v.literal("extension")
);

/** Either the account was written, or a proposal was filed for it. */
export type AccountWriteResult =
  | { accountId: Id<"projectAccounts"> }
  | { requested: true; requestId: Id<"changeRequests"> };

const accountWriteResultValidator = v.union(
  v.object({ accountId: v.id("projectAccounts") }),
  v.object({ requested: v.literal(true), requestId: v.id("changeRequests") })
);

/**
 * Composed shared-account credential actions — Stage 3, Phase 3.
 *
 * The direct-to-Convex replacements for the WorkOS Vault calls that POST
 * /api/accounts and PATCH /api/accounts/[id] used to make in apps/web. Credential
 * plaintext now travels to Convex, which encrypts it into WorkOS Vault via the
 * internal vault primitive and persists only the opaque ref.
 *
 * Identity: unlike the variables mutations (which derive identity from ctx), the
 * accounts mutations take an explicit convex user Id. Because these are PUBLIC
 * actions, the current user's _id is resolved from the verified JWT identity
 * here — NEVER accepted as an arg — so a caller cannot impersonate another user.
 *
 * ZERO-DATA-LOSS: the vault payload is byte-identical to the route's
 * serializeAccountVault (`{"username","password"}`); refs pass through untouched;
 * create rolls back a newly minted ref if the insert fails, and rotate restores
 * the previous credentials in place if the update mutation rejects.
 */

/** Resolve the current caller's convex user _id from the verified JWT. */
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

/** Vault payload for an account — byte-identical to lib/account-payload's serializeAccountVault. */
export function serializeAccountVault(
  username: string,
  password: string
): string {
  return JSON.stringify({ username, password });
}

const createWithCredentialsArgs = {
  projectId: v.id("projects"),
  name: v.string(),
  websiteUrl: v.optional(v.string()),
  username: v.string(),
  password: v.string(),
  description: v.optional(v.string()),
  environments: v.array(v.string()),
  override: v.optional(v.boolean()),
  source: v.optional(sourceValidator),
};

/**
 * Replaces the WorkOS Vault write path of POST /api/accounts. Encrypts the
 * credentials first, then inserts the account with the returned ref; a failed
 * insert best-effort deletes the now-orphaned vault object (same ordering as the
 * route's create-rollback).
 */
export const createWithCredentials = action({
  args: createWithCredentialsArgs,
  returns: accountWriteResultValidator,
  handler: async (ctx, args): Promise<AccountWriteResult> =>
    createAccountAs(ctx, await requireCurrentUserId(ctx), args),
});

/**
 * The create pipeline for an already-verified user. `createWithCredentials`
 * resolves the user from the dashboard session; the MCP server resolves it
 * from an OAuth token. `createCore` authorizes that user.
 */
export async function createAccountAs(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: ObjectType<typeof createWithCredentialsArgs>
): Promise<AccountWriteResult> {
  const project = await ctx.runQuery(
    internal.features.projects.queries._getById,
    {
      projectId: args.projectId,
    }
  );
  if (!project) {
    throw new ConvexError("Project not found");
  }

  // Protection is resolved before the vault write so a proposal and a
  // direct create mint exactly one object either way.
  const protectedEnvs: string[] = await ctx.runQuery(
    internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
    { projectId: args.projectId, environments: args.environments }
  );
  const needsRequest = protectedEnvs.length > 0 && args.override !== true;
  // Break-glass is authorized BEFORE the vault write; the mutation checks
  // it again, but only once the credential object already exists.
  if (protectedEnvs.length > 0 && !needsRequest) {
    await assertCanOverrideProtection(ctx, userId, args.projectId);
  }

  // The project's own organizationId is authoritative for the vault key
  // context and the mutation — never a client-supplied value.
  const vault = await ctx.runAction(
    internal.features.vault.vault.createSecret,
    {
      name: `account:${args.name}:${Date.now()}`,
      value: serializeAccountVault(args.username, args.password),
      organizationId: project.organizationId,
      projectId: args.projectId,
      environment: "account",
    }
  );

  if (needsRequest) {
    try {
      const requestId: Id<"changeRequests"> = await ctx.runMutation(
        internal.features.changeRequests.mutations.createStaged,
        {
          projectId: args.projectId,
          resourceType: "account",
          kind: "create",
          environments: args.environments,
          payload: JSON.stringify({
            name: args.name,
            websiteUrl: args.websiteUrl,
            description: args.description,
            environments: args.environments,
          }),
          vaultRef: vault.id,
          label: args.name,
          source: args.source ?? "web",
          requestedBy: userId,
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

  let accountId: Id<"projectAccounts">;
  try {
    accountId = await ctx.runMutation(
      internal.features.accounts.mutations._createFor,
      {
        projectId: args.projectId,
        createdBy: userId,
        name: args.name,
        websiteUrl: args.websiteUrl,
        description: args.description,
        environments: args.environments,
        vaultRef: vault.id,
        override: args.override,
      }
    );
  } catch (mutationError) {
    try {
      await ctx.runAction(internal.features.vault.vault.deleteSecret, {
        vaultRef: vault.id,
      });
    } catch {
      // Best-effort — vaultGc reconciles any straggler.
    }
    throw mutationError;
  }

  return { accountId };
}

const updateWithCredentialsArgs = {
  accountId: v.id("projectAccounts"),
  name: v.optional(v.string()),
  websiteUrl: v.optional(v.string()),
  username: v.optional(v.string()),
  password: v.optional(v.string()),
  description: v.optional(v.string()),
  environments: v.optional(v.array(v.string())),
  override: v.optional(v.boolean()),
  source: v.optional(sourceValidator),
};

/**
 * Replaces the WorkOS Vault read/update path of PATCH /api/accounts/[id]. When
 * both username and password are present the credentials are rewritten IN PLACE
 * (same vaultRef, new version) after snapshotting the previous value, so a
 * mutation rejection can roll the vault object back — Vault and Convex stay
 * consistent with the HTTP result. Metadata-only updates never touch Vault.
 *
 * The route validates the username/password pairing (both-or-neither) and
 * returns 400 before calling this, so a lone credential here is treated as
 * metadata-only.
 */
export const updateWithCredentials = action({
  args: updateWithCredentialsArgs,
  returns: accountWriteResultValidator,
  handler: async (ctx, args): Promise<AccountWriteResult> =>
    updateAccountAs(ctx, await requireCurrentUserId(ctx), args),
});

/** The update pipeline for an already-verified person; see createAccountAs. */
export async function updateAccountAs(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: ObjectType<typeof updateWithCredentialsArgs>
): Promise<AccountWriteResult> {
  const credentialsChanged =
    args.username !== undefined && args.password !== undefined;

  // Resolve the account + its vaultRef and verify access server-side. Require
  // WRITE when rotating credentials so the request is rejected BEFORE any
  // vault write; metadata-only stays on READ (the mutation still enforces
  // write and no vault write happens).
  const account = await ctx.runQuery(internal.features.accounts.queries.get, {
    accountId: args.accountId,
    userId,
    minimumAccess: credentialsChanged ? "write" : "read",
  });

  const protectedEnvs: string[] = await ctx.runQuery(
    internal.features.changeRequests.queries.protectedEnvironmentsForWrite,
    {
      projectId: account.projectId,
      accountId: args.accountId,
      environments: args.environments,
    }
  );

  if (protectedEnvs.length > 0 && args.override === true) {
    // Break-glass rewrites the LIVE credentials in place, so authorize it
    // before the vault write rather than compensating afterwards.
    await assertCanOverrideProtection(ctx, userId, account.projectId);
  }

  // A pending proposal must never touch the live credentials, so the
  // protected path seals them into a NEW vault object and stages it;
  // apply swaps the pointer and destroys the old object.
  if (protectedEnvs.length > 0 && args.override !== true) {
    let stagedVaultRef: string | undefined;
    if (credentialsChanged) {
      const project = await ctx.runQuery(
        internal.features.projects.queries._getById,
        { projectId: account.projectId }
      );
      if (!project) {
        throw new ConvexError("Project not found");
      }
      const staged = await ctx.runAction(
        internal.features.vault.vault.createSecret,
        {
          name: `account:${args.name ?? account.name}:${Date.now()}`,
          value: serializeAccountVault(args.username!, args.password!),
          organizationId: project.organizationId,
          projectId: account.projectId,
          environment: "account",
        }
      );
      stagedVaultRef = staged.id;
    }

    try {
      const requestId: Id<"changeRequests"> = await ctx.runMutation(
        internal.features.changeRequests.mutations.createStaged,
        {
          projectId: account.projectId,
          resourceType: "account",
          kind: "update",
          targetId: args.accountId,
          environments: touchedEnvironments(
            account.environments,
            args.environments
          ),
          payload: JSON.stringify({
            name: args.name,
            websiteUrl: args.websiteUrl,
            description: args.description,
            environments: args.environments,
          }),
          vaultRef: stagedVaultRef,
          label: args.name ?? account.name,
          source: args.source ?? "web",
          requestedBy: userId,
        }
      );
      return { requested: true as const, requestId };
    } catch (error) {
      if (stagedVaultRef) {
        await ctx
          .runAction(internal.features.vault.vault.deleteSecret, {
            vaultRef: stagedVaultRef,
          })
          .catch(() => {});
      }
      throw error;
    }
  }

  let previousVaultValue: string | null = null;
  let updatedVersionId: string | undefined;
  if (credentialsChanged) {
    previousVaultValue = await ctx.runAction(
      internal.features.vault.vault.readSecret,
      {
        vaultRef: account.vaultRef,
      }
    );
    const updated = await ctx.runAction(
      internal.features.vault.vault.updateSecret,
      {
        vaultRef: account.vaultRef,
        value: serializeAccountVault(args.username!, args.password!),
      }
    );
    updatedVersionId = updated.versionId;
  }

  try {
    await ctx.runMutation(internal.features.accounts.mutations._updateFor, {
      accountId: args.accountId,
      userId,
      name: args.name,
      websiteUrl: args.websiteUrl,
      description: args.description,
      environments: args.environments,
      credentialsChanged,
      override: args.override,
    });
  } catch (mutationError) {
    // Compensating rollback: restore the prior credentials so a failed
    // request does not leave the account's vault value mutated. Guard it with
    // the version we just wrote (version_check): if a concurrent update has
    // since moved the object forward, the rollback is rejected rather than
    // clobbering that newer value (lost-update).
    if (previousVaultValue !== null) {
      try {
        await ctx.runAction(internal.features.vault.vault.updateSecret, {
          vaultRef: account.vaultRef,
          value: previousVaultValue,
          versionCheck: updatedVersionId,
        });
      } catch {
        // Best-effort — either a version conflict (a newer write won, keep
        // it) or a transient failure; surfaced via the original error below.
      }
    }
    throw mutationError;
  }

  return { accountId: args.accountId };
}
