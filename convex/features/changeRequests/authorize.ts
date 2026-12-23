import { ConvexError } from "convex/values";
import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import {
  requireAccountAccess,
  requireFileAccess,
  requireVariableAccess,
} from "../../lib/authHelpers";
import {
  assertAcrossProjects,
  assertOrgAction,
  assertProjectAction,
  assertProjectCapability,
  assertRowCapability,
  sharedEnvironmentScope,
} from "../../lib/authz";
import type { CapabilityKey } from "../../lib/capabilities";
import { parseVariablePayload, payloadReach } from "./apply";
import { touchedEnvironments } from "../../lib/protection";
import {
  appliesToOf,
  assertLiveReach,
  isSharedHolder,
  isWorkspace,
  projectsInReaches,
  reachOf,
  type Reach,
} from "../../lib/projectKind";

/**
 * The authorization a change request has to pass, shared by the mutation
 * that files one and the query an action calls BEFORE minting a vault
 * object for it.
 */

export type ResourceType = "variable" | "account" | "file";
export type ChangeKind =
  "create" | "update" | "delete" | "restore" | "rollback" | "share";

/** The row a proposal targets. Null for a create, which has none yet. */
export type ChangeTarget =
  Doc<"environmentVariables"> | Doc<"projectAccounts"> | Doc<"projectFiles">;

const CREATE_ACTIONS = {
  variable: "project:create_variable",
  account: "project:create_account",
  file: "project:create_file",
} as const;

const DELETE_ACTIONS = {
  variable: "project:delete_variable",
  account: "project:delete_account",
  file: "project:delete_file",
} as const;

/** What the proposal is allowed to write, as the server derives it. */
export type AuthorizedChange = {
  /** The row being written. Null for a create, which has none yet. */
  target: ChangeTarget | null;
  /**
   * What the write touches before the payload's own environments are added:
   * the target's current set, plus for a rollback the historical version's,
   * which rollbackCore restores.
   */
  currentEnvironments: string[];
};

/**
 * The environments the named version spans, and proof that it exists. A
 * rollback restores them, so a proposal that omits them would file a
 * production rollback as an unprotected change; a version that is missing
 * would only fail at approval, leaving the request stuck as pending.
 */
async function rollbackVersionEnvironments(
  ctx: QueryCtx,
  variableId: Id<"environmentVariables">,
  targetVersion: number | undefined
): Promise<string[]> {
  if (targetVersion === undefined) {
    throw new ConvexError("A rollback request needs a version to restore");
  }
  const version = await ctx.db
    .query("variableVersions")
    .withIndex("by_variable_and_version", (q) =>
      q.eq("variableId", variableId).eq("version", targetVersion)
    )
    .first();
  if (!version) {
    throw new ConvexError(
      `Version ${targetVersion} does not exist for this variable`
    );
  }
  return version.environments;
}

/**
 * The proposal must be one the requester could have made directly if the
 * environment were not protected — protection adds a second approver, it
 * never grants access nobody had. Also proves the target exists and belongs
 * to the project the request is filed against, and hands it back so the
 * caller derives the stored version and environments from the row rather
 * than from the client.
 */
export async function assertCouldWriteDirectly(
  ctx: QueryCtx,
  actorId: Id<"users">,
  project: Doc<"projects">,
  args: {
    resourceType: ResourceType;
    kind: ChangeKind;
    targetId?: string;
    /** The version a rollback restores; required for that kind. */
    targetVersion?: number;
    /** Shared rows: the reach the payload proposes. */
    reach?: Reach;
  }
): Promise<AuthorizedChange> {
  const { resourceType, kind, targetId } = args;
  const shared = isSharedHolder(project);
  if (shared && resourceType !== "variable") {
    throw new ConvexError("Only variables can be shared");
  }
  // A project list belongs to shared rows only; anywhere else the proposal
  // could be filed but never applied. A list must name live projects.
  if (args.reach !== undefined) {
    if (!shared) {
      throw new ConvexError("Only a shared variable has a project list.");
    }
    await assertLiveReach(
      ctx.db,
      project.organizationId,
      appliesToOf(args.reach)
    );
  }

  // Only variables keep a version history to roll back to.
  if (kind === "rollback" && resourceType !== "variable") {
    throw new ConvexError("Rollback is only supported for variables");
  }

  // rollbackCore requires this org-level capability on the apply path, so a
  // requester without it could only ever file a request nobody can apply.
  if (kind === "rollback") {
    await assertOrgAction(
      ctx,
      actorId,
      project.organizationId,
      "org:rollback_variable"
    );
  }

  if (kind === "create") {
    if (shared) {
      await assertRowCapability(
        ctx,
        actorId,
        project,
        appliesToOf(args.reach ?? "all"),
        "project.variables.create"
      );
    } else {
      await assertProjectAction(
        ctx,
        actorId,
        project._id,
        CREATE_ACTIONS[resourceType],
        project
      );
    }
    return { target: null, currentEnvironments: [] };
  }
  // A share targets a row that still lives in its own project and moves it
  // onto the holder, which is the request's project. Writing it needs the
  // update right in every project the payload reaches.
  if (kind === "share") {
    if (!isSharedHolder(project)) {
      throw new ConvexError("Only variables can be shared");
    }
    const id = targetId
      ? ctx.db.normalizeId("environmentVariables", targetId)
      : null;
    const variable = id ? await ctx.db.get(id) : null;
    const source = variable ? await ctx.db.get(variable.projectId) : null;
    if (
      !variable ||
      variable.deletedAt ||
      !source ||
      source.deletedAt !== undefined ||
      isWorkspace(source) ||
      source.organizationId !== project.organizationId
    ) {
      throw new ConvexError("Target variable not found");
    }
    // The project it is shared from keeps the value it has today, so it must
    // stay in the list (adoptIntoHolderCore refuses the same at approval).
    const proposed = appliesToOf(args.reach ?? "all");
    if (proposed !== undefined && !proposed.includes(source._id)) {
      throw new ConvexError(
        `"${source.name}" must stay in the list: the value it has today is the one being shared.`
      );
    }
    await assertRowCapability(
      ctx,
      actorId,
      project,
      proposed,
      "project.variables.update"
    );
    return { target: variable, currentEnvironments: variable.environments };
  }

  const isWrite = kind === "update" || kind === "rollback";
  const notFound = `Target ${resourceType} not found`;
  let target: ChangeTarget;

  if (resourceType === "account") {
    const id = targetId
      ? ctx.db.normalizeId("projectAccounts", targetId)
      : null;
    const account = id ? await ctx.db.get(id) : null;
    if (!account || account.projectId !== project._id) {
      throw new ConvexError(notFound);
    }
    if (isWrite) {
      await requireAccountAccess(ctx, actorId, account, "write", project);
      return { target: account, currentEnvironments: account.environments };
    }
    target = account;
  } else if (resourceType === "file") {
    const id = targetId ? ctx.db.normalizeId("projectFiles", targetId) : null;
    const file = id ? await ctx.db.get(id) : null;
    if (!file || file.projectId !== project._id) {
      throw new ConvexError(notFound);
    }
    if (isWrite) {
      await requireFileAccess(ctx, actorId, file, "write", project);
      return { target: file, currentEnvironments: file.environments };
    }
    target = file;
  } else {
    const id = targetId
      ? ctx.db.normalizeId("environmentVariables", targetId)
      : null;
    const variable = id ? await ctx.db.get(id) : null;
    if (!variable || variable.projectId !== project._id) {
      throw new ConvexError(notFound);
    }
    if (isWrite) {
      await requireVariableAccess(ctx, actorId, variable, "write", project);
      // A shared row is written only with the update right in every project
      // it reaches now, and in every project a proposed reach adds; a
      // per-variable grant is not enough. updateCore applies the same rule
      // when the request is approved.
      if (shared) {
        await assertRowCapability(
          ctx,
          actorId,
          project,
          variable.appliesTo,
          "project.variables.update"
        );
        if (args.reach !== undefined) {
          await assertRowCapability(
            ctx,
            actorId,
            project,
            appliesToOf(args.reach),
            "project.variables.update"
          );
        }
      }
      return {
        target: variable,
        currentEnvironments:
          kind === "rollback"
            ? touchedEnvironments(
                variable.environments,
                await rollbackVersionEnvironments(
                  ctx,
                  variable._id,
                  args.targetVersion
                )
              )
            : variable.environments,
      };
    }
    target = variable;
    if (shared) {
      await assertRowCapability(
        ctx,
        actorId,
        project,
        variable.appliesTo,
        "project.variables.delete"
      );
      return { target, currentEnvironments: target.environments };
    }
  }

  await assertProjectAction(
    ctx,
    actorId,
    project._id,
    DELETE_ACTIONS[resourceType],
    project
  );
  return { target, currentEnvironments: target.environments };
}

/**
 * Every reach a request on the shared holder touches, so scope and
 * protection are decided across all of them: the target's current reach
 * (its project list when it lives on the holder, or the project it is
 * shared FROM when a share moves an own row in) and the proposed one. A
 * share that names no reach is applied as every project, so it is checked
 * as every project too. Pure so the rule is testable.
 */
export function requestReaches(
  target: Pick<Doc<"environmentVariables">, "projectId" | "appliesTo"> | null,
  holderId: Id<"projects">,
  proposed: Reach | undefined
): Reach[] {
  const reaches: Reach[] = [];
  const isShare = target !== null && target.projectId !== holderId;
  if (target) {
    reaches.push(isShare ? [target.projectId] : reachOf(target.appliesTo));
  }
  // Applied as `payload.reach ?? "all"` (apply.ts, authorize's share branch).
  const effective = proposed ?? (isShare ? "all" : undefined);
  if (effective !== undefined) reaches.push(effective);
  return reaches.length > 0 ? reaches : ["all"];
}

/** One reach covering all of them, for a single capability check. */
export function unionReach(reaches: readonly Reach[]): Reach {
  if (reaches.some((reach) => reach === "all")) return "all";
  return [
    ...new Set(reaches.flatMap((reach) => (reach === "all" ? [] : reach))),
  ];
}

/**
 * The environment scope a request is held to. An ordinary project uses the
 * requester's scope there (`projectScope`). A request on the shared holder
 * uses the intersection of their scope in every project the row reaches,
 * before and after: reading the holder unions scopes across projects, which
 * would let a scoped role widen a shared row.
 */
export async function requestEnvironmentScope(
  ctx: QueryCtx,
  actorId: Id<"users">,
  project: Doc<"projects">,
  target: ChangeTarget | null,
  proposedReach: Reach | undefined,
  projectScope: string[] | undefined
): Promise<string[] | undefined> {
  if (!isSharedHolder(project)) return projectScope;
  return sharedEnvironmentScope(
    ctx,
    actorId,
    project.organizationId,
    await projectsInReaches(
      ctx.db,
      project.organizationId,
      requestReaches(
        target && "key" in target ? target : null,
        project._id,
        proposedReach
      )
    )
  );
}

/**
 * The real projects a request is about. An ordinary request: its own
 * project. A request on the hidden shared holder: every live project the row
 * reaches before and after (for a share, the project it comes from too).
 * Lists, counts, review and approval decide on these, never on the holder,
 * which nobody is assigned to.
 */
export async function requestProjects(
  ctx: QueryCtx,
  request: Pick<Doc<"changeRequests">, "targetId" | "payload" | "resourceType">,
  project: Doc<"projects">
): Promise<Doc<"projects">[]> {
  if (!isSharedHolder(project)) return [project];
  return projectsInReaches(
    ctx.db,
    project.organizationId,
    await holderRequestReaches(ctx, request, project._id)
  );
}

/**
 * Whether a request on the shared holder reaches this live project. One
 * read (the target row), no project listing, so a list can scan many.
 */
export async function holderRequestReachesProject(
  ctx: QueryCtx,
  request: Pick<Doc<"changeRequests">, "targetId" | "payload" | "resourceType">,
  holderId: Id<"projects">,
  projectId: Id<"projects">
): Promise<boolean> {
  const reaches = await holderRequestReaches(ctx, request, holderId);
  return reaches.some((reach) => reach === "all" || reach.includes(projectId));
}

async function holderRequestReaches(
  ctx: QueryCtx,
  request: Pick<Doc<"changeRequests">, "targetId" | "payload" | "resourceType">,
  holderId: Id<"projects">
): Promise<Reach[]> {
  const id =
    request.targetId !== undefined
      ? ctx.db.normalizeId("environmentVariables", request.targetId)
      : null;
  const target = id ? await ctx.db.get(id) : null;
  const proposed =
    request.resourceType === "variable"
      ? payloadReach(ctx, parseVariablePayload(request.payload).reach)
      : undefined;
  return requestReaches(target, holderId, proposed);
}

/**
 * A capability on a request: on its own project for an ordinary one; for
 * one on the shared holder, through ANY project it reaches for read and in
 * EVERY project it reaches for anything else (approve, cancel), with the
 * environment scope intersected across them. A holder request whose
 * projects are all gone falls back to the holder check (owner class).
 */
export async function assertRequestCapability(
  ctx: QueryCtx,
  actorId: Id<"users">,
  request: Pick<Doc<"changeRequests">, "targetId" | "payload" | "resourceType">,
  project: Doc<"projects">,
  capability: CapabilityKey
) {
  const projects = await requestProjects(ctx, request, project);
  if (!isSharedHolder(project) || projects.length === 0) {
    return assertProjectCapability(
      ctx,
      actorId,
      project._id,
      capability,
      project
    );
  }
  return assertAcrossProjects(ctx, actorId, projects, capability);
}
