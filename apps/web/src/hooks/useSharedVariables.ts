"use client";

import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { sanitizeConvexError } from "@/lib/error-messages";
import { isSharedReach, toReachArg, type Reach } from "@/lib/shared-variables";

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
    setReach: useMutation(api.features.shared.mutations.setReach),
    removeFromProject: useMutation(
      api.features.shared.mutations.removeFromProject
    ),
    remove: useMutation(api.features.shared.mutations.remove),
    revertToShared: useMutation(api.features.shared.mutations.revertToShared),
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

/**
 * State behind a drawer's Projects row: the picked reach, the clash check it
 * triggers, and which clashing projects the user chose to overwrite.
 * Keeping theirs is the default. A choice belongs to the reach, key and
 * environments it was made for; changing any of them starts safe again.
 */
export function useReachPicker(
  sharing:
    | {
        currentProjectId: Id<"projects">;
        initialReach: Reach;
        projects: readonly { _id: Id<"projects"> }[];
        disabled?: boolean;
        checkClashes?: { variableId?: Id<"environmentVariables"> };
      }
    | undefined,
  form: { key: string; value: string; environments: readonly string[] }
) {
  const [reach, setReach] = useState<Reach>(() => sharing?.initialReach ?? []);
  const scope = JSON.stringify([reach, form.key, form.environments]);
  const [choices, setChoices] = useState<{
    scope: string;
    replaced: ReadonlySet<Id<"projects">>;
  }>({ scope, replaced: new Set() });
  const replaced: ReadonlySet<Id<"projects">> =
    choices.scope === scope ? choices.replaced : new Set();
  const shared = isSharedReach(reach);
  const checking =
    sharing?.checkClashes !== undefined && !sharing.disabled && shared;
  const check = useClashes({
    projectId: sharing?.currentProjectId,
    key: form.key,
    environments: form.environments,
    reach,
    value: form.value,
    variableId: sharing?.checkClashes?.variableId,
    enabled: checking,
  });
  const clashes = check.clashes;

  return {
    reach,
    setReach,
    shared,
    count: reach === "all" ? (sharing?.projects.length ?? 0) : reach.length,
    clashes,
    /** Why a shared save must wait: the preview is pending or failed. */
    blocked: !checking
      ? null
      : check.status === "checking"
        ? "Checking the other projects. Try again in a moment."
        : check.status === "failed"
          ? `Could not check the other projects: ${check.error}`
          : null,
    pending: checking && check.status === "checking",
    replaced,
    setReplace: (projectId: Id<"projects">, replace: boolean) => {
      const next = new Set(replaced);
      if (replace) next.add(projectId);
      else next.delete(projectId);
      setChoices({ scope, replaced: next });
    },
    /**
     * What the form adds to its submission: the reach and the projects whose
     * different own value the user chose to replace (everything else stays
     * theirs, on the server too). A shared value carries no tags or
     * rotation, so those drop with their hidden controls.
     */
    formFields: sharing
      ? {
          reach,
          replaceTheirs: clashes
            .filter(
              (clash) =>
                clash.verdict === "different" && replaced.has(clash.projectId)
            )
            .map((clash) => clash.projectId),
          ...(shared
            ? { tagIds: undefined, rotationFrequencyDays: undefined }
            : {}),
        }
      : {},
  };
}

export type ReachPicker = ReturnType<typeof useReachPicker>;
