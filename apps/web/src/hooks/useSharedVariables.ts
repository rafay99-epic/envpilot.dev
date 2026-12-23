"use client";

import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { sanitizeConvexError } from "@/lib/error-messages";
import {
  addedProjects,
  isSharedReach,
  pickedReach,
  reachConflictNote,
  sameReach,
  toReachArg,
  type Reach,
} from "@/lib/shared-variables";

/** Shared rows that reach this project, its holder id and the tier cap. */
export function useSharedForProject(projectId: Id<"projects"> | undefined) {
  return useQuery(
    api.features.shared.queries.forProject,
    projectId ? { projectId } : "skip"
  );
}

/** Projects for the Projects toggles. Pass undefined to skip (drawer shut). */
export function useSharedPicker(
  organizationId: Id<"organizations"> | undefined
) {
  return useQuery(
    api.features.shared.queries.projectsForPicker,
    organizationId ? { organizationId } : "skip"
  );
}

export type PickerProject = FunctionReturnType<
  typeof api.features.shared.queries.projectsForPicker
>[number];

export function useSharedActions() {
  return {
    create: useAction(api.features.shared.actions.create),
    update: useAction(api.features.shared.actions.update),
    makeShared: useAction(api.features.shared.actions.makeShared),
    removeFromProject: useMutation(
      api.features.shared.mutations.removeFromProject
    ),
    remove: useMutation(api.features.shared.mutations.remove),
    revertAllToShared: useMutation(
      api.features.shared.mutations.revertAllToShared
    ),
    proposeChange: useMutation(api.features.changeRequests.mutations.create),
  };
}

export type Clash = FunctionReturnType<
  typeof api.features.shared.actions.checkClashes
>[number];

const NO_CLASHES: Clash[] = [];

type CheckArgs = FunctionArgs<typeof api.features.shared.actions.checkClashes>;

/** A clash preview: settled results, still checking, or a failed check. */
export type ClashCheck =
  | { status: "idle" | "checking"; clashes: Clash[] }
  | { status: "ready"; clashes: Clash[] }
  | { status: "failed"; clashes: Clash[]; error: string };

/**
 * Projects that already hold their own value for this key, checked 400ms
 * after the inputs settle. `value` (a new variable) or `variableId` (an
 * existing one) lets the server tell same from different.
 */
export function useClashes(args: {
  projectId: Id<"projects"> | undefined;
  key: string;
  environments: readonly string[];
  reach: Reach;
  value?: string;
  variableId?: Id<"environmentVariables">;
  enabled: boolean;
}): ClashCheck {
  const check = useAction(api.features.shared.actions.checkClashes);
  const [result, setResult] = useState<{ input: string; check: ClashCheck }>({
    input: "",
    check: { status: "idle", clashes: NO_CLASHES },
  });
  const { projectId, key, environments, reach, value, variableId, enabled } =
    args;
  const request: CheckArgs | null =
    enabled && projectId !== undefined && key !== "" && environments.length > 0
      ? {
          projectId,
          key,
          environments: [...environments],
          reach: toReachArg(reach),
          value: value || undefined,
          variableId,
        }
      : null;
  // Serialized so the effect re-runs when the content changes, not on every
  // fresh array the form hands in.
  const input = request ? JSON.stringify(request) : "";

  useEffect(() => {
    if (input === "") return;
    const parsed: CheckArgs = JSON.parse(input);
    let live = true;
    const timer = setTimeout(() => {
      check(parsed)
        .then((clashes) => {
          if (live) setResult({ input, check: { status: "ready", clashes } });
        })
        .catch((error: unknown) => {
          if (!live) return;
          setResult({
            input,
            check: {
              status: "failed",
              clashes: NO_CLASHES,
              error: sanitizeConvexError(error),
            },
          });
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [input, check]);

  if (input === "") return { status: "idle", clashes: NO_CLASHES };
  return result.input === input
    ? result.check
    : { status: "checking", clashes: NO_CLASHES };
}

type ReachPickerSharing = {
  currentProjectId: Id<"projects">;
  initialReach: Reach;
  projects: readonly { _id: Id<"projects"> }[] | undefined;
  disabled?: boolean;
  /** A shared pick cannot be saved (the tier cap): the reason. */
  sharedBlocked?: string;
  /** The tier cap is not known yet: a shared pick waits, neutrally. */
  sharedPending?: boolean;
  checkClashes?: {
    variableId?: Id<"environmentVariables">;
    /**
     * Editing an existing shared row: check only the projects added since
     * the drawer opened. Their own values stay (the edit cannot replace
     * them), so the check informs and never blocks.
     */
    keepOnly?: true;
  };
};

/**
 * What the clash preview asks about, and whether it runs. Editing an
 * existing shared row (keepOnly) asks only about added projects, by key,
 * since nothing there can be replaced.
 */
function clashTarget(
  sharing: ReachPickerSharing | undefined,
  reach: Reach,
  value: string,
  /** The reach the drawer opened with; added projects count from here. */
  opened: Reach
): {
  enabled: boolean;
  reach: Reach;
  keepOnly: boolean;
  /** The projects list is still loading, so added projects are unknown. */
  waiting?: boolean;
  value?: string;
  variableId?: Id<"environmentVariables">;
} {
  const checkClashes = sharing?.checkClashes;
  const keepOnly = checkClashes?.keepOnly !== undefined;
  if (!sharing || !checkClashes || sharing.disabled) {
    return { enabled: false, reach, keepOnly };
  }
  if (
    checkClashes.keepOnly &&
    sharing.projects === undefined &&
    !sameReach(reach, opened)
  ) {
    return { enabled: false, reach, keepOnly, waiting: true };
  }
  if (!checkClashes.keepOnly) {
    // A new value can only be compared once it is typed; sharing an
    // existing row compares its stored value (variableId).
    const comparable = value !== "" || checkClashes.variableId !== undefined;
    return {
      enabled: isSharedReach(reach) && comparable,
      reach,
      keepOnly,
      value,
      variableId: checkClashes.variableId,
    };
  }
  const added = addedProjects(
    opened,
    reach,
    (sharing.projects ?? []).map((project) => project._id)
  );
  return { enabled: added.length > 0, reach: added, keepOnly };
}

/**
 * The reach a drawer shows: the live one until the user touches Projects,
 * then their pick. It remembers the reach the drawer opened with (the
 * sharing config can arrive after mount, while its data loads), and a
 * disabled row (editing only this project) drops an earlier pick so the
 * screen matches what is saved.
 */
function usePickedReach(sharing: ReachPickerSharing | undefined) {
  const live = sharing?.initialReach ?? [];
  const [opened, setOpened] = useState<Reach | null>(
    sharing ? sharing.initialReach : null
  );
  if (opened === null && sharing) setOpened(sharing.initialReach);
  const [picked, setReach] = useState<Reach | null>(null);
  if (sharing?.disabled && picked !== null) setReach(null);
  return {
    ...pickedReach(opened ?? live, live, picked),
    opened: opened ?? live,
    setReach,
  };
}

/** How many projects a reach covers; "all" counts the listed ones. */
function reachCount(
  reach: Reach,
  projects: readonly unknown[] | undefined
): number {
  return reach === "all" ? (projects?.length ?? 0) : reach.length;
}

/**
 * Whether the save waits, neutrally: the clash preview is running, the
 * projects list it needs is still loading, or a new shared pick waits on
 * the tier cap being known.
 */
function isPending(
  target: ReturnType<typeof clashTarget>,
  check: ClashCheck,
  reach: Reach,
  sharing: ReachPickerSharing | undefined
): boolean {
  if (target.waiting) return true;
  if (target.enabled && check.status === "checking") return true;
  return isSharedReach(reach) && !target.keepOnly && !!sharing?.sharedPending;
}

/** The tier-cap reason, when a NEW pick would share and the cap is hit. */
function sharedLimitReason(
  sharing: ReachPickerSharing | undefined,
  reach: Reach,
  editingShared: boolean
): string | null {
  if (editingShared || !isSharedReach(reach)) return null;
  return sharing?.sharedBlocked ?? null;
}

/**
 * Why a save must stop: the projects moved under the user's pick, or a
 * replacing save's preview failed.
 */
function blockReason(
  check: ClashCheck,
  replacing: boolean,
  conflictKey: string | null
): string | null {
  if (conflictKey !== null) return reachConflictNote(conflictKey);
  // A pending check is not an error: the submit waits, disabled, with a
  // neutral hint (see `pending`).
  if (!replacing) return null;
  if (check.status === "failed") {
    return `Could not check the other projects: ${check.error}`;
  }
  return null;
}

/**
 * State behind a drawer's Projects row: the picked reach, the clash check it
 * triggers, and which clashing projects the user chose to overwrite.
 * Keeping theirs is the default. A choice belongs to the reach, key,
 * environments and value it was made for; changing any of them starts safe
 * again.
 */
export function useReachPicker(
  sharing: ReachPickerSharing | undefined,
  form: { key: string; value: string; environments: readonly string[] }
) {
  const { reach, setReach, edited, conflict, opened } = usePickedReach(sharing);
  // Held in memory only, like the form's own state; never logged or sent.
  const scope = JSON.stringify([
    reach,
    form.key,
    form.environments,
    form.value,
  ]);
  const [choices, setChoices] = useState<{
    scope: string;
    replaced: ReadonlySet<Id<"projects">>;
  }>({ scope, replaced: new Set() });
  const replaced: ReadonlySet<Id<"projects">> =
    choices.scope === scope ? choices.replaced : new Set();
  const target = clashTarget(sharing, reach, form.value, opened);
  const check = useClashes({
    projectId: sharing?.currentProjectId,
    key: form.key,
    environments: form.environments,
    reach: target.reach,
    value: target.value,
    variableId: target.variableId,
    enabled: target.enabled,
  });
  const clashes = check.clashes;
  const limitBlocked = sharedLimitReason(sharing, reach, target.keepOnly);

  return {
    reach,
    setReach,
    // An existing shared row (the keepOnly check marks its drawer) stays
    // shared even when it reaches one project; a new pick is shared only
    // with more than one.
    shared: target.keepOnly || isSharedReach(reach),
    count: reachCount(reach, sharing?.projects),
    clashes,
    /** The tier cap, when the pick would share: the submit is disabled. */
    limitBlocked,
    blocked:
      limitBlocked ??
      blockReason(
        check,
        target.enabled && !target.keepOnly,
        conflict ? form.key : null
      ),
    /** The user changed Projects and the row's projects moved meanwhile. */
    conflict,
    /** The user changed Projects from what the drawer opened with. */
    edited,
    pending: isPending(target, check, reach, sharing),
    replaced,
    setReplace: (projectId: Id<"projects">, replace: boolean) => {
      const next = new Set(replaced);
      if (replace) next.add(projectId);
      else next.delete(projectId);
      setChoices({ scope, replaced: next });
    },
    formFields: {
      ...submissionFields(sharing, target.keepOnly, reach, clashes, replaced),
      ...(sharing ? { reachEdited: edited } : {}),
    },
  };
}

/**
 * What the form adds to its submission: the reach, plus either the added
 * projects that keep their own value (editing a shared row) or the projects
 * whose different own value the user chose to replace (everything else
 * stays theirs, on the server too).
 */
function submissionFields(
  sharing: ReachPickerSharing | undefined,
  keepOnly: boolean,
  reach: Reach,
  clashes: readonly Clash[],
  replaced: ReadonlySet<Id<"projects">>
) {
  if (!sharing) return {};
  if (keepOnly) {
    return {
      reach,
      keptOwn: clashes.map(({ projectId, name }) => ({ projectId, name })),
    };
  }
  return {
    reach,
    replaceTheirs: clashes
      .filter(
        (clash) =>
          clash.verdict === "different" &&
          clash.canReplace &&
          replaced.has(clash.projectId)
      )
      .map((clash) => clash.projectId),
  };
}

export type ReachPicker = ReturnType<typeof useReachPicker>;
