import { v, ConvexError, type Infer } from "convex/values";
import { query, internalQuery, type QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireAuthedUser } from "../../lib/identity";
import {
  assertAcrossProjects,
  assertProjectAction,
  assertProjectCapability,
  assertRowCapability,
  bypassesAssignment,
  getActiveMembership,
  getRoleProfile,
  hasCapability,
  getVariableAccess,
  getVariableAccessIn,
  loadCallerVariableAccess,
  variableAccessFor,
  type CallerVariableAccess,
  isEnvironmentScopeAllowed,
} from "../../lib/authz";
import {
  activeProjectsQuery,
  appliesToOf,
  findSharedHolder,
  isSharedHolder,
  isWorkspace,
  reachedProjects,
  reaches,
  reachOf,
  type Reach,
} from "../../lib/projectKind";
import { protectedEnvironmentsIn } from "../../lib/protection";
import { unknownEnvironments } from "../../lib/environments";
import { resolveFeatureValue } from "../featureRegistry/resolver";
import {
  checkCountedLimit,
  countSharedVariables,
} from "../featureRegistry/gates";
import {
  assertUnchangedSince,
  assertValidVariableFields,
  assertWithinEnvironmentScope,
  environmentConflictMessage,
  findEnvironmentConflicts,
  mapVariableRow,
  resolveProjectAccessContext,
} from "../variables/helpers";

/**
 * Reads for shared variables. Every shared row lives on the organization's
 * one holder (lib/projectKind.ts) and reaches the projects its `appliesTo`
 * names, or every project when it names none.
 */

/** Hard bound on shared rows read per request. A partial list is refused. */
const SHARED_READ_CAP = 1000;

export const reachValidator = v.union(
  v.object({ all: v.literal(true) }),
  v.object({ projectIds: v.array(v.id("projects")) })
);

export function toReach(reach: Infer<typeof reachValidator>): Reach {
  return "all" in reach ? "all" : reach.projectIds;
}

async function holderRows(
  ctx: QueryCtx,
  holder: Doc<"projects">
): Promise<Doc<"environmentVariables">[]> {
  const rows = await ctx.db
    .query("environmentVariables")
    .withIndex("by_project_deleted", (q) =>
      q.eq("projectId", holder._id).eq("deletedAt", undefined)
    )
    .take(SHARED_READ_CAP + 1);
  if (rows.length > SHARED_READ_CAP) {
    throw new ConvexError(
      `This organization has more than ${SHARED_READ_CAP} shared variables, refusing a partial read. Contact support to raise the limit.`
    );
  }
  return rows;
}

/** The tier's cap on live shared variables; null = unlimited. */
async function sharedLimit(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<number | null> {
  const { value } = await resolveFeatureValue(
    ctx.db,
    organizationId,
    "shared_variables_limit"
  );
  if (value === null || value === true) return null;
  return value === false ? 0 : value;
}

/**
 * Shared rows that reach this project, for the variable list pills and the
 * drawers. Includes rows overridden here (`overriddenHere`). Values never
 * appear, only the vaultRef the normal reveal path re-authorizes.
 */
export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    const resolved = await resolveProjectAccessContext(
      ctx,
      args.projectId,
      actor._id
    );
    if (!resolved || isWorkspace(resolved.project)) {
      return { holderId: null, rows: [], limit: { used: 0, max: null } };
    }
    const { project, access } = resolved;
    // Grant-only members see no shared surface at all, not even its size.
    if (!access.isOwner && !access.assigned) {
      return { holderId: null, rows: [], limit: { used: 0, max: null } };
    }
    const max = await sharedLimit(ctx, project.organizationId);
    const holder = await findSharedHolder(ctx.db, project.organizationId);
    if (!holder) {
      return { holderId: null, rows: [], limit: { used: 0, max } };
    }
    const all = await holderRows(ctx, holder);
    const limit = { used: all.length, max };

    // This project's own rows per shared key, read by key through the index
    // so the override flags are exact however many own rows it has.
    const ownByKey = new Map<string, Doc<"environmentVariables">[]>();
    const ownRows = async (key: string) => {
      let rows = ownByKey.get(key);
      if (!rows) {
        rows = (
          await ctx.db
            .query("environmentVariables")
            .withIndex("by_project_and_key", (q) =>
              q.eq("projectId", args.projectId).eq("key", key)
            )
            .collect()
        ).filter((row) => row.deletedAt === undefined);
        ownByKey.set(key, rows);
      }
      return rows;
    };

    // Environments every shared row reaching this project covers, per key:
    // what revertAllToShared takes off an own row.
    const sharedEnvsByKey = new Map<string, Set<string>>();
    for (const row of all) {
      if (!reaches(row.appliesTo, args.projectId)) continue;
      const envs = sharedEnvsByKey.get(row.key) ?? new Set<string>();
      for (const env of row.environments) envs.add(env);
      sharedEnvsByKey.set(row.key, envs);
    }

    // Reverting an own row narrows it (an update: write access to that row)
    // or, when nothing is left, trashes it (the delete right here). Both
    // resolved once per call, the same checks updateCore and removeCore make.
    let caller: CallerVariableAccess | null | undefined;
    let canDeleteHere: boolean | undefined;
    const canRevertOwn = async (own: Doc<"environmentVariables">) => {
      const covered = sharedEnvsByKey.get(own.key) ?? new Set<string>();
      if (own.environments.every((env) => covered.has(env))) {
        canDeleteHere ??= await assertProjectCapability(
          ctx,
          actor._id,
          project._id,
          "project.variables.delete",
          project
        )
          .then(() => true)
          .catch(() => false);
        return canDeleteHere;
      }
      if (caller === undefined) {
        caller = await loadCallerVariableAccess(
          ctx,
          actor._id,
          project.organizationId
        );
      }
      return (
        caller !== null &&
        variableAccessFor(caller, own, [project._id]) === "write"
      );
    };

    const projects = await activeProjectsQuery(
      ctx.db,
      project.organizationId
    ).collect();
    const byId = new Map(projects.map((p) => [p._id, p]));

    // Write ability per project, resolved once. The mutation stays the
    // authority; this only decides whether the UI offers the edit.
    const writeScope = new Map<Id<"projects">, string[] | undefined | null>();
    const canWriteIn = async (p: Doc<"projects">, envs: string[]) => {
      if (!writeScope.has(p._id)) {
        writeScope.set(
          p._id,
          await assertProjectCapability(
            ctx,
            actor._id,
            p._id,
            "project.variables.update",
            p
          )
            .then((result) => result.environmentScope)
            .catch(() => null)
        );
      }
      const scope = writeScope.get(p._id);
      return scope !== null && isEnvironmentScopeAllowed(scope, envs);
    };

    // The exact check `remove` (removeCore) runs, once per distinct reach.
    const deleteByReach = new Map<string, Promise<boolean>>();
    const canDeleteRow = (row: Doc<"environmentVariables">) => {
      const reachKey = JSON.stringify(row.appliesTo ?? "all");
      let result = deleteByReach.get(reachKey);
      if (!result) {
        result = assertRowCapability(
          ctx,
          actor._id,
          holder,
          row.appliesTo,
          "project.variables.delete"
        )
          .then(() => true)
          .catch(() => false);
        deleteByReach.set(reachKey, result);
      }
      return result;
    };

    const rows = [];
    for (const row of all) {
      if (!reaches(row.appliesTo, args.projectId)) continue;
      if (
        !isEnvironmentScopeAllowed(access.environmentScope, row.environments)
      ) {
        continue;
      }
      const reached =
        row.appliesTo === undefined
          ? projects
          : row.appliesTo.flatMap((id) => byId.get(id) ?? []);
      let canEdit = reached.length > 0;
      for (const p of reached) {
        if (!canEdit) break;
        canEdit = await canWriteIn(p, row.environments);
      }
      // Revealing reads the value through THIS project: its assignment,
      // scope and the row's grants. The access context resolved above holds
      // all three, so this is the list rule with no per-row reads.
      const canReveal = mapVariableRow(row, access).hasAccess;
      const shadowing = (await ownRows(row.key)).filter((own) =>
        own.environments.some((env) => row.environments.includes(env))
      );
      let canRevert = shadowing.length > 0;
      for (const own of shadowing) {
        if (!canRevert) break;
        canRevert = await canRevertOwn(own);
      }
      rows.push({
        variableId: row._id,
        key: row.key,
        environments: row.environments,
        description: row.description,
        isSensitive: row.isSensitive,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        rotationFrequencyDays: row.rotationFrequencyDays ?? null,
        // Same shape as listWithAccess rows, so tag badges and the tag
        // filter treat shared rows like the project's own.
        tagIds: row.tagIds,
        // Only for callers who may reveal it. The web's paginated list reads
        // own rows only, so this is the shared row's only ref.
        ...(canReveal ? { vaultRef: row.vaultRef } : {}),
        canReveal,
        reach: reachOf(row.appliesTo),
        reachedProjects: reached.map((p) => ({ _id: p._id, name: p.name })),
        overriddenHere: shadowing.length > 0,
        // The own row's version for an "Only this project" edit's
        // expectedVersion: set when exactly one own row overlaps.
        ownVersion: shadowing.length === 1 ? shadowing[0].version : null,
        // Exactly which of its environments this project's own rows take
        // over, so the list never has to infer it from loaded pages.
        overriddenEnvironments: row.environments.filter((env) =>
          shadowing.some((own) => own.environments.includes(env))
        ),
        // Whether "Use shared value" on the own row(s) here would go through.
        canRevert,
        canEdit,
        canDelete: await canDeleteRow(row),
      });
    }
    rows.sort((a, b) => a.key.localeCompare(b.key));
    return { holderId: holder._id, rows, limit };
  },
});

/**
 * Active projects the caller can see, for the Projects toggles. `canWrite`
 * (update) gates editing a shared row's reach, `canCreate` gates picking a
 * project when creating one.
 */
export const projectsForPicker = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, args) => {
    const actor = await requireAuthedUser(ctx);
    // The same rule as assertProjectCapability, resolved once: the owner
    // class reaches every project, everyone else their assigned ones, and
    // the role's capabilities decide what they may do there.
    const membership = await getActiveMembership(
      ctx,
      args.organizationId,
      actor._id
    );
    if (!membership) return [];
    const profile = await getRoleProfile(ctx, membership.role);
    const owner = bypassesAssignment(profile);
    const assigned = owner
      ? null
      : new Set(
          (
            await ctx.db
              .query("projectMembers")
              .withIndex("by_user", (q) => q.eq("userId", actor._id))
              .collect()
          ).map((row) => row.projectId)
        );
    if (!hasCapability(profile, "project.read")) return [];
    const canWrite = hasCapability(profile, "project.variables.update");
    const canCreate = hasCapability(profile, "project.variables.create");
    const out = [];
    for (const project of await activeProjectsQuery(
      ctx.db,
      args.organizationId
    ).collect()) {
      if (assigned && !assigned.has(project._id)) continue;
      out.push({ _id: project._id, name: project.name, canWrite, canCreate });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
});

const planMode = v.union(
  v.literal("check"),
  v.literal("create"),
  v.literal("share")
);

export type Clash = {
  projectId: Id<"projects">;
  name: string;
  variableId: Id<"environmentVariables">;
  environments: string[];
  /**
   * Where to compare its value, or null when the caller cannot read the row:
   * such a row is never compared and never replaced, it stays an own value.
   */
  value: { vaultRef: string; hash: string | null } | null;
  /** The caller may move it to the trash (project.variables.delete). */
  canDelete: boolean;
  /** Its last write when planned; a write refuses if it moved since. */
  updatedAt: number;
};

export type SharePlan = {
  organizationId: Id<"organizations">;
  projectId: Id<"projects">;
  key: string;
  environments: string[];
  /** The row being made shared (mode "share", or a check against it). */
  source: {
    variableId: Id<"environmentVariables">;
    vaultRef: string;
    hash: string | null;
  } | null;
  clashes: Clash[];
  protectedEnvironments: string[];
};

/**
 * Everything a shared write must know BEFORE an action mints a vault object:
 * authorization across the reach, the tier cap, shared-vs-shared uniqueness,
 * the own copies it would replace, and whether a reached project protects
 * one of the environments. The mutation that follows re-checks all of it.
 *
 * Modes: "check" only reads (clash preview), "create" a new shared value,
 * "share" an existing own variable moving onto the holder.
 */
export const _plan = internalQuery({
  args: {
    mode: planMode,
    reach: reachValidator,
    projectId: v.optional(v.id("projects")),
    variableId: v.optional(v.id("environmentVariables")),
    key: v.optional(v.string()),
    environments: v.optional(v.array(v.string())),
    description: v.optional(v.string()),
    /** Projects whose different own value the caller chose to replace. */
    replaceTheirs: v.optional(v.array(v.id("projects"))),
    /** Share mode: the source row's version the editor opened. */
    expectedVersion: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SharePlan> => {
    const actor = await requireAuthedUser(ctx);

    const source = args.variableId ? await ctx.db.get(args.variableId) : null;
    if (args.variableId && (!source || source.deletedAt !== undefined)) {
      throw new ConvexError("Variable not found");
    }
    const projectId = source?.projectId ?? args.projectId;
    const key = source?.key ?? args.key;
    const environments = source?.environments ?? args.environments;
    if (!projectId || key === undefined || !environments) {
      throw new ConvexError("Name a project, a key and its environments.");
    }
    const project = await ctx.db.get(projectId);
    if (!project || project.deletedAt || isWorkspace(project)) {
      throw new ConvexError("Project not found");
    }
    if (environments.length === 0) {
      throw new ConvexError("At least one environment is required");
    }
    const unknown = unknownEnvironments(environments);
    if (unknown.length > 0) {
      throw new ConvexError(`Unknown environment "${unknown[0]}".`);
    }

    const reach = toReach(args.reach);
    const appliesTo = appliesToOf(reach);
    const reached = await reachedProjects(
      ctx.db,
      project.organizationId,
      appliesTo
    );
    if (appliesTo !== undefined && reached.length !== appliesTo.length) {
      throw new ConvexError("One of the picked projects is not available.");
    }
    if (reached.length === 0) {
      throw new ConvexError("Pick at least one project to share with.");
    }
    if (
      args.mode === "share" &&
      appliesTo !== undefined &&
      !appliesTo.includes(project._id)
    ) {
      throw new ConvexError(
        `"${project.name}" must stay in the list: the value it has today is the one being shared.`
      );
    }

    const holder = await findSharedHolder(ctx.db, project.organizationId);

    if (args.mode === "check") {
      // Comparing against a source row's value needs read on that row, or
      // the verdict is an equality oracle for a value the caller cannot see.
      if (
        source &&
        (await getVariableAccess(ctx, actor._id, source, project)) === null
      ) {
        throw new ConvexError("Variable not found");
      }
      await assertProjectAction(
        ctx,
        actor._id,
        projectId,
        "project:read",
        project
      );
    } else {
      assertValidVariableFields({ key, description: args.description });
      const auth = await assertAcrossProjects(
        ctx,
        actor._id,
        reached,
        args.mode === "create"
          ? "project.variables.create"
          : "project.variables.update"
      );
      assertWithinEnvironmentScope(auth.environmentScope, environments);
      // After authorization (the refusal names the key) and before the
      // action reads or writes any vault object.
      if (source) {
        assertUnchangedSince(source.key, source.version, args.expectedVersion);
      }

      const limit = await checkCountedLimit(
        ctx.db,
        project.organizationId,
        "shared_variables_limit",
        (cap) => countSharedVariables(ctx.db, holder?._id ?? null, cap)
      );
      if (!limit.allowed) {
        throw new ConvexError(
          `Shared variable limit reached (${limit.current}/${limit.limit}). Upgrade your plan to share more.`
        );
      }
      if (holder) {
        const conflicts = await findEnvironmentConflicts(ctx, {
          projectId: holder._id,
          key,
          environments,
        });
        if (conflicts.length > 0) {
          throw new ConvexError(environmentConflictMessage(key, conflicts));
        }
      }
    }

    const clashes: Clash[] = [];
    const canDeleteIn = new Map<Id<"projects">, boolean>();
    for (const target of reached) {
      const rows = await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_and_key", (q) =>
          q.eq("projectId", target._id).eq("key", key)
        )
        .collect();
      for (const row of rows) {
        if (row.deletedAt !== undefined || row._id === source?._id) continue;
        if (!row.environments.some((env) => environments.includes(env))) {
          continue;
        }
        // A value the caller cannot read is never compared, in any mode:
        // the verdict (or whether replacing it fails) would be an equality
        // oracle for someone else's secret. It stays that project's own
        // value, and a preview does not mention it.
        const readable =
          (await getVariableAccess(ctx, actor._id, row, target)) !== null;
        if (!readable && args.mode === "check") continue;
        if (!canDeleteIn.has(target._id)) {
          canDeleteIn.set(
            target._id,
            await assertProjectCapability(
              ctx,
              actor._id,
              target._id,
              "project.variables.delete",
              target
            )
              .then(() => true)
              .catch(() => false)
          );
        }
        clashes.push({
          projectId: target._id,
          name: target.name,
          variableId: row._id,
          environments: row.environments,
          value: readable
            ? {
                vaultRef: row.vaultRef,
                hash: await storedHash(ctx, row.vaultRef),
              }
            : null,
          canDelete: canDeleteIn.get(target._id) ?? false,
          updatedAt: row.updatedAt,
        });
      }
    }

    // Preflight, before any verdict exists: a readable copy in a project the
    // caller asked to replace must be deletable by them. Deciding this from
    // permissions and choices alone keeps the outcome independent of the
    // values, and a protected request never stages a replacement its
    // requester could not apply. Same-value copies the caller cannot delete
    // simply stay (copiesToTrash).
    if (args.mode !== "check") {
      const blocked = clashes.find(
        (clash) =>
          clash.value !== null &&
          !clash.canDelete &&
          replaceableEnvironments(clash, environments) &&
          (args.replaceTheirs ?? []).includes(clash.projectId)
      );
      if (blocked) {
        throw new ConvexError(
          `"${blocked.name}" has its own ${key}. Replacing it needs the "project.variables.delete" permission there; keep its value instead.`
        );
      }
    }

    return {
      organizationId: project.organizationId,
      projectId,
      key,
      environments,
      source: source
        ? {
            variableId: source._id,
            vaultRef: source.vaultRef,
            hash: await storedHash(ctx, source.vaultRef),
          }
        : null,
      clashes,
      protectedEnvironments: environments.filter((env) =>
        reached.some((p) => protectedEnvironmentsIn(p, [env]).length > 0)
      ),
    };
  },
});

/** A copy can be replaced only when the shared row covers all it holds. */
export function replaceableEnvironments(
  clash: Pick<Clash, "environments">,
  environments: readonly string[]
): boolean {
  return clash.environments.every((env) => environments.includes(env));
}

async function storedHash(
  ctx: QueryCtx,
  vaultRef: string
): Promise<string | null> {
  const row = await ctx.db
    .query("vaultValueHashes")
    .withIndex("by_vault_ref", (q) => q.eq("vaultRef", vaultRef))
    .first();
  return row?.hash ?? null;
}

export type SharedRowForProject = {
  holderId: Id<"projects">;
  organizationId: Id<"organizations">;
  key: string;
  environments: string[];
  description?: string;
  isSensitive: boolean;
  vaultRef: string;
  version: number;
  /** This project's own row for the key, when it already overrides it. */
  ownVariableId: Id<"environmentVariables"> | null;
  /** May the caller read the shared value through this project? */
  canReveal: boolean;
  rotationFrequencyDays?: number;
};

/** A shared row as seen through one project it reaches, for edits. */
export const _sharedRowFor = internalQuery({
  args: {
    variableId: v.id("environmentVariables"),
    projectId: v.id("projects"),
  },
  handler: async (ctx, args): Promise<SharedRowForProject> => {
    const actor = await requireAuthedUser(ctx);
    const row = await ctx.db.get(args.variableId);
    const holder = row ? await ctx.db.get(row.projectId) : null;
    const resolved = await resolveProjectAccessContext(
      ctx,
      args.projectId,
      actor._id
    );
    if (
      !row ||
      row.deletedAt !== undefined ||
      !holder ||
      !isSharedHolder(holder) ||
      !resolved ||
      resolved.project.organizationId !== holder.organizationId ||
      !reaches(row.appliesTo, args.projectId) ||
      !(resolved.access.isOwner || resolved.access.assigned) ||
      !isEnvironmentScopeAllowed(
        resolved.access.environmentScope,
        row.environments
      )
    ) {
      throw new ConvexError("Shared variable not found");
    }
    const own = (
      await ctx.db
        .query("environmentVariables")
        .withIndex("by_project_and_key", (q) =>
          q.eq("projectId", args.projectId).eq("key", row.key)
        )
        .collect()
    ).find(
      (candidate) =>
        candidate.deletedAt === undefined &&
        candidate.environments.some((env) => row.environments.includes(env))
    );
    return {
      holderId: holder._id,
      organizationId: holder.organizationId,
      key: row.key,
      environments: row.environments,
      description: row.description,
      isSensitive: row.isSensitive,
      vaultRef: row.vaultRef,
      version: row.version,
      ownVariableId: own?._id ?? null,
      rotationFrequencyDays: row.rotationFrequencyDays,
      canReveal:
        (await getVariableAccessIn(ctx, actor._id, row, resolved.project)) !==
        null,
    };
  },
});
