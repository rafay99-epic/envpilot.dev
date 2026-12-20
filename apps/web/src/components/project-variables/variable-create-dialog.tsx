"use client";

import { toast } from "sonner";
import type { Id } from "@convex/_generated/dataModel";
import {
  VariableCreateDrawer,
  type VariableFormData,
} from "@/components/variables";
import { useCreateVariable } from "@/hooks/queries";
import {
  useSharedActions,
  useSharedForProject,
  useSharedPicker,
} from "@/hooks";
import { sanitizeConvexError, isTierLimitError } from "@/lib/error-messages";
import { createLogger } from "@/lib/logger";
import { isSharedReach, toReachArg } from "@/lib/shared-variables";

const log = createLogger("app/dashboard/project-detail");

// Add/Request Variable drawer plus the create mutation behind it.
export function VariableCreateDialog({
  isOpen,
  onClose,
  projectId,
  organizationId,
  projectName,
  canCreateVariable,
}: {
  isOpen: boolean;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  organizationId: Id<"organizations"> | undefined;
  projectName: string;
  canCreateVariable: boolean;
}) {
  const createVariable = useCreateVariable(canCreateVariable);
  const { create: createShared } = useSharedActions();
  // Picking projects is a direct write; a request-only caller files for this
  // project alone. Both reads run only while the drawer is open.
  const offerProjects = isOpen && canCreateVariable;
  const picker = useSharedPicker(offerProjects ? organizationId : undefined);
  const sharedLimit = useSharedForProject(
    offerProjects ? projectId : undefined
  )?.limit;
  const atLimit =
    sharedLimit !== undefined &&
    sharedLimit.max !== null &&
    sharedLimit.used >= sharedLimit.max;

  const handleCreateVariable = async (
    data: VariableFormData,
    options?: { silent?: boolean }
  ): Promise<{ requested: boolean }> => {
    if (!projectId) return { requested: false };
    if (data.reach && isSharedReach(data.reach)) {
      return createSharedVariable(projectId, data);
    }
    try {
      const result = await createVariable.mutateAsync({
        key: data.key,
        value: data.value,
        description: data.description || undefined,
        environments: data.environments,
        projectId,
        isSensitive: data.isSensitive,
        rotationFrequencyDays: data.rotationFrequencyDays,
        tagIds: data.tagIds,
      });

      // A bulk paste reports its own single summary, so per-variable toasts
      // would stack one per entry behind it.
      if (!options?.silent) {
        toast.success(
          result.requested
            ? "Sent for approval."
            : "Variable created successfully."
        );
      }
      return { requested: result.requested };
    } catch (err) {
      // Convex redacts plain Error messages to "Server Error" in production,
      // so the readable text only survives inside a ConvexError payload.
      // sanitizeConvexError unwraps it; the classifiers read the result.
      const raw = sanitizeConvexError(err);
      const message = isTierLimitError(raw)
        ? "Variable limit reached. Upgrade to Pro for unlimited variables."
        : // A conflict names the clashing environment(s) — surface it
          // verbatim (same key across DIFFERENT environments is legal).
          raw || "Failed to create variable";
      log.error(
        "project_variable_create_failed",
        {
          projectId,
          organizationId,
          key: data.key,
          environments: data.environments,
        },
        err
      );
      if (!options?.silent) toast.error(message);
      // Re-throw with the friendly message — the create drawer's form shows
      // err.message in its inline banner, never the raw backend text. A silent
      // caller still needs the throw: that is how it counts the failure.
      throw new Error(message);
    }
  };

  const createSharedVariable = async (
    projectId: Id<"projects">,
    data: VariableFormData
  ): Promise<{ requested: boolean }> => {
    try {
      const result = await createShared({
        projectId,
        key: data.key,
        value: data.value,
        environments: data.environments,
        description: data.description || undefined,
        isSensitive: data.isSensitive,
        reach: toReachArg(data.reach ?? [projectId]),
        replaceTheirs: data.replaceTheirs ?? [],
      });
      const requested = "requested" in result;
      toast.success(
        requested ? "Sent for approval." : "Shared variable created."
      );
      return { requested };
    } catch (err) {
      const message =
        sanitizeConvexError(err) || "Failed to create shared variable";
      log.error(
        "project_shared_variable_create_failed",
        { projectId, organizationId, key: data.key },
        err
      );
      toast.error(message);
      throw new Error(message);
    }
  };

  return (
    <VariableCreateDrawer
      isOpen={isOpen}
      onClose={onClose}
      onCreate={handleCreateVariable}
      organizationId={organizationId}
      projectId={projectId}
      title={canCreateVariable ? "Add Variables" : "Request Variables"}
      submitLabel={canCreateVariable ? "Create Variable" : "Submit Request"}
      sharing={
        canCreateVariable && projectId
          ? {
              projects: picker,
              currentProjectId: projectId,
              initialReach: [projectId],
              right: "canCreate",
              lockCurrent: true,
              hint: `Leave it on just ${projectName} for a normal variable. Pick more and they share one value: edit once, every project updates.`,
              checkClashes: {},
              // The cap is unknown until forProject loads: wait, neutrally.
              sharedPending: sharedLimit === undefined,
              sharedBlocked: atLimit
                ? "Shared variable limit reached. Upgrade your plan to share more."
                : undefined,
              notice: atLimit ? (
                <p className="rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning">
                  Shared variable limit reached ({sharedLimit.used}/
                  {sharedLimit.max}). Upgrade your plan to share more.
                </p>
              ) : undefined,
            }
          : undefined
      }
    />
  );
}
