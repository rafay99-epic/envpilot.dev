import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

/**
 * Client-side rules for shared variables: how a project's own rows and the
 * shared rows that reach it become one list, and how the Projects toggles
 * turn into the reach the backend takes.
 */

export type SharedRow = FunctionReturnType<
  typeof api.features.shared.queries.forProject
>["rows"][number];

/** Stored reach: every project (including future ones), or exactly these. */
export type Reach = "all" | Id<"projects">[];

/** What the shared actions and mutations take. */
export type ReachArg = { all: true } | { projectIds: Id<"projects">[] };

export function toReachArg(reach: Reach): ReachArg {
  return reach === "all" ? { all: true } : { projectIds: reach };
}

/**
 * Whether picking this reach for a NEW write shares the value: more than one
 * project, or all. One project is a normal variable. An existing shared row
 * stays shared whatever its reach (it lives on the holder); see
 * `reachesOnlyOne` for how a one-project shared row behaves.
 */
export function isSharedReach(reach: Reach): boolean {
  return reach === "all" || reach.length > 1;
}

/**
 * A shared row whose explicit project list is a single project (the others
 * were removed). It is still shared and listed as "1 project", but there is
 * no other project: every edit is for all of it (no "Only this project") and
 * delete has one choice. An "all projects" row never counts, even when the
 * org has one project today: it also reaches every project created later.
 */
export function reachesOnlyOne(
  row: Pick<SharedRow, "reach" | "reachedProjects">
): boolean {
  return row.reach !== "all" && row.reachedProjects.length === 1;
}

/** Same items, any order. */
export function sameMembers(
  a: readonly string[],
  b: readonly string[]
): boolean {
  const set = new Set(a);
  return a.length === b.length && b.every((item) => set.has(item));
}

export function sameReach(a: Reach, b: Reach): boolean {
  if (a === "all" || b === "all") return a === b;
  return sameMembers(a, b);
}

/**
 * Flip one project in or out. Leaving "all" turns it into every listed
 * project except the one switched off; with only that project listed, it
 * becomes just that project (All turns off). An explicit reach never
 * becomes empty: the last project stays on.
 */
export function toggleReach(
  reach: Reach,
  projectId: Id<"projects">,
  allIds: readonly Id<"projects">[]
): Reach {
  if (reach === "all") {
    const others = allIds.filter((id) => id !== projectId);
    return others.length === 0 ? [projectId] : others;
  }
  const next = reach.includes(projectId)
    ? reach.filter((id) => id !== projectId)
    : [...reach, projectId];
  return next.length === 0 ? reach : next;
}

/**
 * The reach a drawer works with. Until the user touches Projects it follows
 * the live row; once they do, it is their pick. `edited` says the pick
 * differs from what the drawer opened with, and `conflict` that the live
 * row also moved since then to something else, so saving the pick would
 * overwrite a change the user never saw. A pick equal to the live reach
 * loses nothing.
 */
export function pickedReach(
  opened: Reach,
  live: Reach,
  picked: Reach | null
): { reach: Reach; edited: boolean; conflict: boolean } {
  if (picked === null) return { reach: live, edited: false, conflict: false };
  const edited = !sameReach(picked, opened);
  return {
    reach: picked,
    edited,
    conflict: edited && !sameReach(live, opened) && !sameReach(picked, live),
  };
}

/**
 * Whether this project splits the key across several own rows for the
 * shared row's environments. "Only this project" writes one own row, so it
 * cannot edit a split key, and it has no single own version to guard with:
 * forProject's `ownVersion` is null both when there is no own row (nothing
 * to guard) and when there are several (refused here instead).
 */
export function hasSplitOwnValues(
  row: Pick<SharedRow, "overriddenHere" | "ownVersion">,
  ownOverlaps: readonly string[][]
): boolean {
  return (
    ownOverlaps.length > 1 || (row.overriddenHere && row.ownVersion === null)
  );
}

/** Distinct projects in an explicit reach that the caller's list lacks. */
export function hiddenReachCount(
  reach: Reach,
  listedIds: readonly Id<"projects">[]
): number {
  if (reach === "all") return 0;
  const listed = new Set(listedIds);
  return new Set(reach.filter((id) => !listed.has(id))).size;
}

/** The versions an edit drawer's form was filled from. */
export type OpenedVersions = {
  id: string;
  version: number;
  ownVersion: number | null;
};

/**
 * The drawer's opened snapshot after a render: kept while the same row stays
 * open, captured afresh when a row opens, dropped when the drawer closes, so
 * reopening a row after it changed never sends the old version.
 */
export function nextOpenedVersions(
  prev: OpenedVersions | null,
  row: Pick<SharedRow, "variableId" | "version" | "ownVersion"> | null
): OpenedVersions | null {
  if (!row) return null;
  if (prev?.id === row.variableId) return prev;
  return {
    id: row.variableId,
    version: row.version,
    ownVersion: row.ownVersion,
  };
}

/** The expectedVersion a save sends: the shared row's, or the own row's. */
export function expectedVersionFor(
  opened: OpenedVersions | null,
  scope: "all" | "this"
): number | undefined {
  if (!opened) return undefined;
  return scope === "all" ? opened.version : (opened.ownVersion ?? undefined);
}

/**
 * Whether an "Only this project" save must find no own row: true when the
 * drawer opened with none, so an own value a teammate created meanwhile is
 * refused instead of overwritten. (Several own rows also read as a null
 * ownVersion, but that case never reaches a save: hasSplitOwnValues blocks
 * Only this project first.)
 */
export function expectOwnAbsentFor(
  opened: OpenedVersions | null,
  scope: "all" | "this"
): boolean | undefined {
  if (!opened || scope !== "this") return undefined;
  return opened.ownVersion === null ? true : undefined;
}

/** The note a drawer shows when its pick would overwrite a moved reach. */
export function reachConflictNote(key: string): string {
  return `The projects for ${key} changed while you were editing. Reopen to see the current list.`;
}

/** Projects `next` reaches that `before` did not, out of the listed ones. */
export function addedProjects(
  before: Reach,
  next: Reach,
  allIds: readonly Id<"projects">[]
): Id<"projects">[] {
  if (before === "all") return [];
  const had = new Set(before);
  return (next === "all" ? allIds : next).filter((id) => !had.has(id));
}

/** The projects a shared row would still reach once `projectId` drops out. */
export function reachWithout(
  row: Pick<SharedRow, "reachedProjects">,
  projectId: Id<"projects">
): Id<"projects">[] {
  return row.reachedProjects
    .map((project) => project._id)
    .filter((id) => id !== projectId);
}

/**
 * Which delete choices a shared row offers, mirroring what the mutations
 * enforce. Removing it from one project narrows its reach (update in every
 * project it reaches); for the last project that is a delete, so only the
 * delete choice is offered. Deleting it everywhere needs delete in every
 * project.
 */
export function sharedDeleteOptions(
  row: Pick<SharedRow, "canEdit" | "canDelete" | "reachedProjects">,
  projectId: Id<"projects">
): { removeHere: boolean; deleteAll: boolean } {
  // As the last project, removing it here is the same as deleting it.
  const lastProject = reachWithout(row, projectId).length === 0;
  return {
    removeHere: row.canEdit && !lastProject,
    deleteAll: row.canDelete,
  };
}

/** The fields of a list row this module reads or adds. */
export interface ListableRow {
  _id: Id<"environmentVariables">;
  key: string;
  description?: string;
  environments: string[];
  isSensitive: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  vaultRef?: string;
  tagIds?: string[];
}

/**
 * A row of the merged list. `shared` is set on rows that live on the shared
 * holder, with `ownOverlaps` holding the environments of each of this
 * project's own rows that overlap it (one entry per row); `overrides` on own rows that shadow shared values here
 * (every same-key shared row they overlap, never empty).
 */
export type MergedRow<T extends ListableRow> = T & {
  shared?: SharedRow;
  ownOverlaps?: string[][];
  overrides?: SharedRow[];
};

/** A shared row in list shape, narrowed to the environments it still serves. */
export function sharedToListable(
  row: SharedRow,
  environments: string[]
): ListableRow {
  return {
    _id: row.variableId,
    key: row.key,
    description: row.description,
    environments,
    isSensitive: row.isSensitive,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    vaultRef: row.vaultRef,
    // Same shape as own rows, so tag badges and the tag filter apply.
    tagIds: row.tagIds,
  };
}

/**
 * How many other projects read the shared values an own value shadows,
 * counted once each across every shadowed row.
 */
export function otherSharingProjects(
  rows: readonly Pick<SharedRow, "reachedProjects">[],
  projectId: Id<"projects">
): number {
  const ids = new Set(
    rows.flatMap((row) => row.reachedProjects.map((project) => project._id))
  );
  ids.delete(projectId);
  return ids.size;
}

/** The shared rows an own row shadows: same key, an environment in common. */
export function shadowedRows(
  own: { key: string; environments: readonly string[] },
  shared: readonly SharedRow[]
): SharedRow[] {
  const envs = new Set(own.environments);
  return shared.filter(
    (candidate) =>
      candidate.key === own.key &&
      candidate.environments.some((env) => envs.has(env))
  );
}

/**
 * The rotation argument for a shared edit: absent when the schedule did not
 * change, null to clear it, else the new number of days. The form reports
 * "off" as 0 or undefined.
 */
export function rotationChange(
  current: number | null,
  picked: number | undefined
): number | null | undefined {
  const before = current ?? 0;
  const after = picked ?? 0;
  if (before === after) return undefined;
  return after === 0 ? null : after;
}

/**
 * Whether this project already has its own value for a shared row's key.
 * The server's `overriddenHere` is exact; the loaded list page may not hold
 * the own row, so it only adds detail when it does.
 */
export function hasOwnValue(
  row: Pick<SharedRow, "overriddenHere">,
  ownOverlaps: readonly string[][] | undefined
): boolean {
  return row.overriddenHere || (ownOverlaps?.length ?? 0) > 0;
}

/**
 * Whether "Only this project" is open to the caller: it updates the
 * project's existing own value when there is one (update right), else
 * creates one (create right). Never when the key is split over several own
 * rows: those are edited directly.
 */
export function canEditOnlyHere(
  row: Pick<SharedRow, "overriddenHere" | "ownVersion">,
  ownOverlaps: readonly string[][] | undefined,
  rights: { canCreate: boolean; canUpdate: boolean }
): boolean {
  if (hasSplitOwnValues(row, ownOverlaps ?? [])) return false;
  return hasOwnValue(row, ownOverlaps) ? rights.canUpdate : rights.canCreate;
}

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Own rows plus the shared rows that reach this project, as one list. A
 * project's own value wins: a shared row keeps only the environments the
 * server says no own row takes over (`overriddenEnvironments`), and drops
 * out when none remain. Shared rows come
 * first, sorted by key; own rows keep the server's order so pagination stays
 * stable. `toRow` builds the list shape for a shared row.
 */
export function mergeSharedRows<T extends ListableRow>(
  own: readonly T[],
  shared: readonly SharedRow[],
  toRow: (row: SharedRow, environments: string[]) => T
): MergedRow<T>[] {
  const ownByKey = new Map<string, T[]>();
  for (const row of own) {
    ownByKey.set(row.key, [...(ownByKey.get(row.key) ?? []), row]);
  }

  const sharedRows = [...shared]
    .sort((a, b) => a.key.localeCompare(b.key))
    .flatMap((row): MergedRow<T>[] => {
      const sameKey = ownByKey.get(row.key) ?? [];
      // The server's list is exact; loaded own pages may miss the own row.
      const taken = new Set(row.overriddenEnvironments);
      const environments = row.environments.filter((env) => !taken.has(env));
      if (environments.length === 0) return [];
      const sharedEnvs = new Set(row.environments);
      const ownOverlaps = sameKey
        .filter((ownRow) =>
          ownRow.environments.some((env) => sharedEnvs.has(env))
        )
        .map((ownRow) => ownRow.environments);
      return [{ ...toRow(row, environments), shared: row, ownOverlaps }];
    });

  const ownRows = own.map((row): MergedRow<T> => {
    const overrides = shadowedRows(row, shared);
    return overrides.length > 0 ? { ...row, overrides } : row;
  });

  return [...sharedRows, ...ownRows];
}

/**
 * Environments for "Only this project": the ones picked in the drawer, plus
 * any this project's own value already has outside the shared row, so the
 * own row never loses an environment the edit was not about. When the own
 * row exists but is not on the loaded page, its environments are left to
 * the server (undefined).
 */
export function ownValueEnvironments(
  picked: readonly string[],
  row: Pick<SharedRow, "environments" | "overriddenHere">,
  ownOverlaps: readonly string[][] | undefined
): string[] | undefined {
  const own = ownOverlaps?.[0];
  if (own) {
    const taken = new Set([...row.environments, ...picked]);
    return [...picked, ...own.filter((env) => !taken.has(env))];
  }
  // The own row exists but is not loaded: its environments are unknown
  // here, so the server keeps them (ownValueProblem refuses a change).
  if (row.overriddenHere) return undefined;
  return [...picked];
}

/**
 * What "Use shared value" does to one own row, for the dialog's wording:
 * trash it when every environment it has is shared, else keep only the
 * environments no shared row covers. The server decides and applies it.
 */
export function revertOutcome(
  ownEnvironments: readonly string[],
  shared: readonly Pick<SharedRow, "environments">[]
): { kind: "delete" } | { kind: "update"; environments: string[] } {
  const sharedEnvs = new Set(shared.flatMap((row) => row.environments));
  const kept = ownEnvironments.filter((env) => !sharedEnvs.has(env));
  return kept.length === 0
    ? { kind: "delete" }
    : { kind: "update", environments: kept };
}

/** The filter bar's sharing choice. */
export type SharingFilter = "shared" | "own" | null;

/**
 * The Shared / Own value filter. With an environment tab selected, an own
 * value counts only where it actually takes over a shared value in that
 * environment, not merely because the row has the environment.
 */
export function matchesSharingFilter(
  row: {
    environments?: readonly string[];
    shared?: SharedRow;
    overrides?: readonly SharedRow[];
  },
  filter: SharingFilter,
  environment: string = "all"
): boolean {
  if (filter === "shared") return row.shared !== undefined;
  if (filter !== "own") return true;
  if (row.overrides === undefined) return false;
  if (environment === "all") return true;
  return (
    (row.environments?.includes(environment) ?? false) &&
    row.overrides.some((shared) => shared.environments.includes(environment))
  );
}

/** Lowercased key/description match, the same rule the server search uses. */
export function matchesSearch(
  row: { key: string; description?: string },
  term: string,
  /** The row's tag names: the server's own-row search matches them too. */
  tagNames: readonly string[] = []
): boolean {
  const needle = term.trim().toLowerCase();
  if (needle === "") return true;
  return (
    row.key.toLowerCase().includes(needle) ||
    (row.description?.toLowerCase().includes(needle) ?? false) ||
    tagNames.some((name) => name.toLowerCase().includes(needle))
  );
}
