"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { Id } from "@convex/_generated/dataModel";
import {
  VariableEditModal,
  type VariableFormData,
} from "@/components/variables";
import {
  useCreateTag,
  useProtection,
  useSharedActions,
  useSharedForProject,
  useSharedPicker,
  type Tag,
} from "@/hooks";
import { useUpdateVariable } from "@/hooks/queries";
import { sanitizeConvexError } from "@/lib/error-messages";
import { createLogger } from "@/lib/logger";
import { isSharedReach, sameMembers, toReachArg } from "@/lib/shared-variables";
import { sharedLimitSharing } from "./shared-limit";
import type { Variable } from "./types";

const log = createLogger("app/dashboard/project-detail");

// Edit modal for one of this project's own variables. Turning on more
// projects makes it a shared variable once the edit is saved.
export function VariableEditDialog({
  variable,
  onClose,
  projectId,
  projectName,
  organizationId,
  canUpdateVariable,
  convexUserId,
  showRotation,
  showTags,
  tags,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
  organizationId: Id<"organizations"> | undefined;
  canUpdateVariable: boolean;
  convexUserId: Id<"users"> | undefined;
  showRotation: boolean;
  showTags: boolean;
  tags: Tag[];
}) {
  const updateVariable = useUpdateVariable();
  const createTag = useCreateTag();
  const protection = useProtection(projectId);
  const { makeShared } = useSharedActions();
  // Own values of a shared key stay own: sharing one would clash with the
  // shared row it overrides. Whether it overrides one is only known once
  // forProject has loaded, so the row waits for it.
  // Read live, not from the row the list handed over when it was clicked.
  const shared = useSharedForProject(variable ? projectId : undefined);
  const sharedRows = shared?.rows;
  const offerProjects =
    variable !== null &&
    sharedRows !== undefined &&
    canUpdateVariable &&
    !shadowsShared(variable, sharedRows);
  const picker = useSharedPicker(offerProjects ? organizationId : undefined);
  // The drawer holds the row as it was clicked. After its own update lands
  // (and a share then fails), a retry must expect the version that update
  // wrote, not the one the drawer opened with.
  const [written, setWritten] = useState<{
    id: string;
    version: number;
  } | null>(null);
  if (!variable && written !== null) setWritten(null);
  const version =
    variable && written?.id === variable._id
      ? written.version
      : variable?.version;

  const handleUpdateVariable = async (
    variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => {
    if (!projectId || !variable) return;
    const sharing = data.reach !== undefined && isSharedReach(data.reach);
    // Turning on more projects alone is a share, not an edit: skip the
    // update so a protected environment files one share request for it.
    if (sharing && !editsFields(variable, data)) {
      await shareAfterSave(variableId, data, false);
      return;
    }
    try {
      const result = await updateVariable.mutateAsync({
        variableId,
        projectId,
        value: data.value || undefined,
        // Send "" through (not undefined) so a cleared description is
        // actually removed server-side — see convex/variables.ts update.
        description: data.description,
        environments: data.environments,
        isSensitive: data.isSensitive,
        changeReason: "Updated via dashboard",
        rotationFrequencyDays: data.rotationFrequencyDays,
        tagIds: data.tagIds,
        // An edit that also shares carries the opened version, so a
        // concurrent change refuses the whole save before anything is
        // written. A plain edit sends none, as before.
        expectedVersion: sharing ? version : undefined,
      });
      if (sharing && !result.requested && version !== undefined) {
        setWritten({ id: variableId, version: version + 1 });
      }

      if (result.requested) {
        // Sharing a row with a pending change would apply that change to
        // the shared value, so the share waits for the approval.
        if (sharing) {
          toast.warning(
            "The edit was sent for approval, so it was not shared yet. Once it is approved, edit the variable again to share it."
          );
        } else {
          toast.success("Sent for approval.");
        }
        return;
      }
      if (!sharing) toast.success("Variable updated successfully.");
    } catch (err) {
      const message = sharing
        ? sanitizeConvexError(err) || "Failed to update variable"
        : err instanceof Error
          ? err.message
          : "Failed to update variable";
      log.error(
        "project_variable_update_failed",
        {
          projectId,
          variableId,
          organizationId,
          environments: data.environments,
        },
        err
      );
      toast.error(message);
      throw sharing ? new Error(message) : err;
    }
    // After the try/catch: the edit landed, so a refused share is reported
    // as exactly that, never as a failed save.
    if (sharing) await shareAfterSave(variableId, data, true);
  };

  /**
   * Shares the row once any edit has landed. A refusal throws, so the
   * drawer stays open with the reason inline, naming what did save.
   */
  const shareAfterSave = async (
    variableId: Id<"environmentVariables">,
    data: VariableFormData,
    edited: boolean
  ) => {
    let result;
    try {
      result = await makeShared({
        variableId,
        reach: toReachArg(data.reach ?? []),
        replaceTheirs: data.replaceTheirs ?? [],
        // The version the drawer opened, or the one this save's own update
        // just wrote (every update bumps it by one): a row someone else
        // changed meanwhile is refused instead of shared.
        expectedVersion:
          version === undefined ? undefined : version + (edited ? 1 : 0),
      });
    } catch (err) {
      const reason = sanitizeConvexError(err);
      const message = edited
        ? `Saved in ${projectName}. Sharing failed: ${reason}`
        : `Sharing failed: ${reason}`;
      log.error(
        "project_variable_share_failed",
        { projectId, variableId },
        err
      );
      toast.error(message);
      throw new Error(message);
    }
    toast.success(
      "requested" in result
        ? edited
          ? `Saved in ${projectName}. Sharing it was sent for approval.`
          : "Sharing it was sent for approval."
        : edited
          ? `Saved in ${projectName} and shared.`
          : "Shared."
    );
  };

  return (
    <VariableEditModal
      isOpen={!!variable}
      onClose={onClose}
      variable={variable}
      onSave={handleUpdateVariable}
      protectedEnvironments={protection?.environments}
      allowedEnvironments={protection?.allowedEnvironments}
      showRotation={showRotation}
      availableTags={tags}
      sharing={
        offerProjects && projectId
          ? {
              projects: picker,
              currentProjectId: projectId,
              initialReach: [projectId],
              right: "canWrite",
              lockCurrent: true,
              hint: `Turn on more projects to share this value with them. ${projectName} stays on.`,
              checkClashes: { variableId: variable._id },
              ...sharedLimitSharing(shared?.limit),
            }
          : undefined
      }
      onCreateTag={
        showTags
          ? async (name, color) => {
              if (!organizationId || !convexUserId) return;
              await createTag.mutateAsync({
                organizationId,
                name,
                color,
              });
            }
          : undefined
      }
    />
  );
}

/**
 * Whether the drawer changes anything besides the projects it reaches,
 * rotation and tags included, so a share-only save never drops an edit.
 */
function editsFields(variable: Variable, data: VariableFormData): boolean {
  return (
    data.value !== "" ||
    data.description !== (variable.description ?? "") ||
    data.isSensitive !== variable.isSensitive ||
    !sameMembers(data.environments, variable.environments) ||
    (data.rotationFrequencyDays ?? 0) !==
      (variable.rotationFrequencyDays ?? 0) ||
    !sameMembers(data.tagIds ?? [], variable.tagIds ?? [])
  );
}

/** Whether this own variable takes over a shared value for its key here. */
function shadowsShared(
  variable: Variable,
  rows: readonly { key: string; environments: string[] }[]
): boolean {
  const envs = new Set(variable.environments);
  return rows.some(
    (row) =>
      row.key === variable.key && row.environments.some((env) => envs.has(env))
  );
}
