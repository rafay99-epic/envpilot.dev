"use client";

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
  useSharedPicker,
  type Tag,
} from "@/hooks";
import { useUpdateVariable } from "@/hooks/queries";
import { sanitizeConvexError } from "@/lib/error-messages";
import { createLogger } from "@/lib/logger";
import { isSharedReach, toReachArg } from "@/lib/shared-variables";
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
  // shared row it overrides.
  const offerProjects =
    variable !== null && canUpdateVariable && !variable.overrides;
  const picker = useSharedPicker(offerProjects ? organizationId : undefined);

  const handleUpdateVariable = async (
    variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => {
    if (!projectId) return;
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
      });

      if (result.requested) {
        toast.success("Sent for approval.");
        return;
      }
      if (data.reach && isSharedReach(data.reach)) {
        await shareAfterSave(variableId, data);
        return;
      }
      toast.success("Variable updated successfully.");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to update variable";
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
      throw err;
    }
  };

  const shareAfterSave = async (
    variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => {
    try {
      const result = await makeShared({
        variableId,
        reach: toReachArg(data.reach ?? []),
        keepTheirs: data.keepTheirs ?? [],
      });
      toast.success(
        "requested" in result
          ? "Saved. Sharing it was sent for approval."
          : "Saved and shared."
      );
    } catch (err) {
      // The edit itself landed; only the share was refused.
      toast.error(`Saved, but not shared: ${sanitizeConvexError(err)}`);
    }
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
              projects: picker ?? [],
              currentProjectId: projectId,
              initialReach: [projectId],
              right: "canWrite",
              lockCurrent: true,
              hint: `Turn on more projects to share this value with them. ${projectName} stays on.`,
              checkClashes: { variableId: variable._id },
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
