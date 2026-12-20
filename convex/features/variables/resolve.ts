import { ConvexError } from "convex/values";
import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { findSharedHolder, isWorkspace, reaches } from "../../lib/projectKind";

/**
 * The effective variable list for a project: its own rows plus every shared
 * row that reaches it, with the project's own value winning.
 *
 * ACCESS MODEL: a shared row is read through the project it reaches, under
 * that project's normal access and environment scope. Callers enforce scope
 * on the resolved list exactly as they do on the project's own rows.
 *
 * Called by the project variable queries, api/reads.ts (REST, MCP, GitHub
 * Action, Docker image), cicd/pull.ts and ide/queries.ts. Resolution is
 * server side, so no client release is needed to pick this up.
 */

export type VariableSource =
  { kind: "own" } | { kind: "shared"; holderId: Id<"projects">; name: string };

export type ResolvedVariable = Doc<"environmentVariables"> & {
  source: VariableSource;
  /** Own row that shadows a shared value for at least one environment. */
  overridesShared?: boolean;
};

export async function resolveEffectiveVariables(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; environment?: string }
): Promise<ResolvedVariable[]> {
  return (await resolveWithin(ctx, args, undefined)).rows;
}

export async function resolveEffectiveVariablesWithin(
  ctx: QueryCtx,
  args: { projectId: Id<"projects"> },
  readLimit: number | undefined
): Promise<{ rows: ResolvedVariable[]; complete: boolean; read: number }> {
  return await resolveWithin(ctx, args, readLimit);
}

async function resolveWithin(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; environment?: string },
  readLimit: number | undefined
): Promise<{ rows: ResolvedVariable[]; complete: boolean; read: number }> {
  let read = 0;
  let complete = true;
  const readRows = async (
    projectId: Id<"projects">
  ): Promise<Doc<"environmentVariables">[]> => {
    const remaining = readLimit === undefined ? undefined : readLimit - read;
    if (remaining !== undefined && remaining <= 0) {
      complete = false;
      return [];
    }
    const rows = await activeRows(ctx, projectId, remaining);
    read += rows.length;
    if (remaining !== undefined && rows.length >= remaining) complete = false;
    return rows;
  };
  const inEnvironment = (row: Doc<"environmentVariables">) =>
    args.environment === undefined ||
    row.environments.includes(args.environment);

  const own = (await readRows(args.projectId)).filter(inEnvironment);

  const project = await ctx.db.get(args.projectId);
  const holder =
    project && !isWorkspace(project)
      ? await findSharedHolder(ctx.db, project.organizationId)
      : null;
  const shared = holder
    ? (await readRows(holder._id)).filter(
        (row) => reaches(row.appliesTo, args.projectId) && inEnvironment(row)
      )
    : [];

  const rows = mergeOwnAndShared(
    own,
    shared,
    holder ? { holderId: holder._id, name: holder.name } : null
  );
  assertNoDuplicatePairs(rows);
  return { rows, complete, read };
}

/**
 * Project value wins. A shared row keeps only the environments no own row of
 * the same key covers, and disappears when none are left. Own rows that
 * shadow a shared environment are flagged `overridesShared`.
 *
 * Pure so the rule is testable without a database.
 */
export function mergeOwnAndShared(
  own: readonly Doc<"environmentVariables">[],
  shared: readonly Doc<"environmentVariables">[],
  holder: { holderId: Id<"projects">; name: string } | null
): ResolvedVariable[] {
  const ownPairs = new Set<string>();
  for (const row of own) {
    for (const env of row.environments) ownPairs.add(pairKey(row.key, env));
  }

  const sharedPairs = new Set<string>();
  const inherited: ResolvedVariable[] = [];
  for (const row of shared) {
    for (const env of row.environments) sharedPairs.add(pairKey(row.key, env));
    const environments = row.environments.filter(
      (env) => !ownPairs.has(pairKey(row.key, env))
    );
    if (environments.length === 0 || !holder) continue;
    inherited.push({
      ...row,
      environments,
      source: { kind: "shared", ...holder },
    });
  }

  const ownRows: ResolvedVariable[] = own.map((row) => {
    const overridesShared = row.environments.some((env) =>
      sharedPairs.has(pairKey(row.key, env))
    );
    return {
      ...row,
      source: { kind: "own" },
      ...(overridesShared ? { overridesShared: true } : {}),
    };
  });

  return [...ownRows, ...inherited];
}

function pairKey(key: string, environment: string): string {
  return `${key}\u0000${environment}`;
}

/** Active rows of one project, at most `limit` when given. */
async function activeRows(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  limit?: number
): Promise<Doc<"environmentVariables">[]> {
  const query = ctx.db
    .query("environmentVariables")
    .withIndex("by_project_deleted", (q) =>
      q.eq("projectId", projectId).eq("deletedAt", undefined)
    );
  return await (limit === undefined ? query.collect() : query.take(limit));
}

/**
 * findEnvironmentConflicts keeps own rows unique among themselves and shared
 * rows unique among themselves, and the merge above settles own against
 * shared. Reaching this is therefore a bug, not a user situation, so it
 * fails loudly instead of shipping a guessed secret to a deploy.
 */
export function assertNoDuplicatePairs(
  rows: readonly ResolvedVariable[]
): void {
  const claimed = new Map<string, string>();

  for (const row of rows) {
    const owner = row.source.kind === "own" ? "this project" : "shared";

    for (const environment of new Set(row.environments)) {
      const pair = pairKey(row.key, environment);
      const existing = claimed.get(pair);
      if (existing !== undefined) {
        throw new ConvexError(
          `"${row.key}" resolves to two variables in ${environment} (${existing} and ${owner}). Refusing to guess which value is correct.`
        );
      }
      claimed.set(pair, owner);
    }
  }
}
