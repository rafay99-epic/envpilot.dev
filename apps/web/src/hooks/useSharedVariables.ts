"use client";

import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { toReachArg, type Reach } from "@/lib/shared-variables";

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
    // Named for what it does: a hook-like name would trip rules-of-hooks
    // at every call site.
    switchToShared: useMutation(api.features.shared.mutations.useSharedValue),
    proposeChange: useMutation(api.features.changeRequests.mutations.create),
  };
}

export type Clash = FunctionReturnType<
  typeof api.features.shared.actions.checkClashes
>[number];

const NO_CLASHES: Clash[] = [];

type CheckArgs = FunctionArgs<typeof api.features.shared.actions.checkClashes>;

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
}): Clash[] {
  const check = useAction(api.features.shared.actions.checkClashes);
  const [result, setResult] = useState<{ input: string; clashes: Clash[] }>({
    input: "",
    clashes: NO_CLASHES,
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
          if (live) setResult({ input, clashes });
        })
        // A failed preview shows no notes; the write re-checks everything.
        .catch(() => {
          if (live) setResult({ input, clashes: NO_CLASHES });
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [input, check]);

  return result.input === input ? result.clashes : NO_CLASHES;
}
