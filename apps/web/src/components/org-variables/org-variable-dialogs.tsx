"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Id } from "@convex/_generated/dataModel";
import {
  SharedVariableDeleteDialog,
  SharedVariableEditDialog,
  VariableDeleteDialog,
  VariableEditDialog,
  type Variable,
} from "@/components/project-variables";
import { useSharedForProject, type Tag } from "@/hooks";
import { sharedToListable, type SharedRow } from "@/lib/shared-variables";
import { ownOverlapsIn, type OrgVariable } from "@/lib/org-variables";

export type OrgVariableAction = {
  kind: "edit" | "delete";
  variable: OrgVariable;
  /**
   * The project filtered on when this was opened. Kept with the action: if
   * that project goes away, a change for it must not become one for all.
   */
  filteredProjectId: Id<"projects"> | undefined;
};

/**
 * Edit and delete for a row of the organization's list, with the project
 * page's own dialogs. A shared row is opened through a project that reads it:
 * the one being filtered on, or else any, and then the change is for all.
 */
export function OrgVariableDialogs({
  action,
  variables,
  onClose,
  organizationId,
  convexUserId,
  canCreateVariable,
  canUpdateVariable,
  showRotation,
  showTags,
  tags,
}: {
  action: OrgVariableAction | null;
  /** The whole list, to find the project's own values for a shared key. */
  variables: readonly OrgVariable[];
  onClose: () => void;
  organizationId: Id<"organizations"> | undefined;
  convexUserId: Id<"users"> | undefined;
  canCreateVariable: boolean;
  canUpdateVariable: boolean;
  showRotation: boolean;
  showTags: boolean;
  tags: Tag[];
}) {
  const picked = action?.variable;
  const filteredProjectId = action?.filteredProjectId;
  const shared = picked?.shared;
  const projectId = shared
    ? (filteredProjectId ?? shared.viaProjectId)
    : picked?.projectId;
  const projectName = shared
    ? (shared.projects.find((project) => project._id === projectId)?.name ?? "")
    : (picked?.projectName ?? "");

  const row = useOpenedSharedRow(
    shared ? picked : undefined,
    projectId,
    onClose
  );
  const sharedVariable: Variable | null =
    row && projectId
      ? {
          ...toVariable(sharedToListable(row, row.environments)),
          shared: row,
          ownOverlaps: ownOverlapsIn(variables, row, projectId),
        }
      : null;
  const ownVariable: Variable | null =
    picked && !shared
      ? {
          ...toVariable(picked),
          permission: picked.permission === "read" ? "read" : "write",
        }
      : null;

  const editing = action?.kind === "edit";
  const deleting = action?.kind === "delete";
  const everyProject = filteredProjectId === undefined;

  return (
    <>
      <VariableEditDialog
        variable={editing ? ownVariable : null}
        onClose={onClose}
        projectId={projectId}
        projectName={projectName}
        organizationId={organizationId}
        canUpdateVariable={canUpdateVariable}
        convexUserId={convexUserId}
        showRotation={showRotation}
        showTags={showTags}
        tags={tags}
      />
      <SharedVariableEditDialog
        variable={editing ? sharedVariable : null}
        onClose={onClose}
        projectId={projectId}
        projectName={projectName}
        organizationId={organizationId}
        canCreateVariable={canCreateVariable}
        canUpdateVariable={canUpdateVariable}
        showRotation={showRotation}
        everyProject={everyProject}
      />
      <VariableDeleteDialog
        variable={deleting ? ownVariable : null}
        onClose={onClose}
        projectId={projectId}
        organizationId={organizationId}
      />
      <SharedVariableDeleteDialog
        variable={deleting ? sharedVariable : null}
        onClose={onClose}
        projectId={projectId}
        projectName={projectName}
        everyProject={everyProject}
      />
    </>
  );
}

/**
 * The shared row as it was when opened: the dialogs follow later changes to it
 * themselves. Closes with a message when it is gone before it could open.
 */
function useOpenedSharedRow(
  picked: OrgVariable | undefined,
  projectId: Id<"projects"> | undefined,
  onClose: () => void
): SharedRow | null {
  const data = useSharedForProject(picked ? projectId : undefined);
  const live = data?.rows.find((row) => row.variableId === picked?._id);
  const [opened, setOpened] = useState<SharedRow | null>(null);
  if (!picked && opened) setOpened(null);
  if (live && opened?.variableId !== live.variableId) setOpened(live);
  const row = opened?.variableId === picked?._id ? opened : null;

  const goneKey = picked && data && !row ? picked.key : null;
  useEffect(() => {
    if (goneKey === null) return;
    toast(`${goneKey} was just deleted or is no longer shared.`);
    onClose();
  }, [goneKey, onClose]);
  return row;
}

/** The fields the project dialogs read. */
function toVariable(
  row: Omit<Variable, "_id" | "permission" | "shared"> & { _id: string }
): Variable {
  return {
    _id: row._id as Id<"environmentVariables">,
    key: row.key,
    description: row.description,
    environments: row.environments,
    isSensitive: row.isSensitive,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    vaultRef: row.vaultRef,
    rotationFrequencyDays: row.rotationFrequencyDays,
    tagIds: row.tagIds,
  };
}
