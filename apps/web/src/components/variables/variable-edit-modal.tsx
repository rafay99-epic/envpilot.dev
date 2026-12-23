"use client";

import type { ReactNode } from "react";
import { DrawerPanel } from "@/components/ui";
import {
  VariableForm,
  type SharingConfig,
  type VariableFormData,
} from "./variable-form";
import type { Id } from "@convex/_generated/dataModel";
import type { Environment } from "@/constants/project";
import type { Tag } from "@/hooks/useTags";

interface Variable {
  _id: Id<"environmentVariables">;
  key: string;
  description?: string;
  environments: string[];
  isSensitive: boolean;
  rotationFrequencyDays?: number;
  tagIds?: string[];
}

interface VariableEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  variable: Variable | null;
  onSave: (
    variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => Promise<void>;
  showRotation?: boolean;
  availableTags?: Tag[];
  onCreateTag?: (name: string, color: string) => Promise<void>;
  /** Environments this project protects; selecting one turns save into a proposal. */
  protectedEnvironments?: readonly string[];
  /** Environments the caller may write to. Defaults to all of them. */
  allowedEnvironments?: readonly string[];
  /** Blast radius of the save, shown above the form. */
  notice?: ReactNode;
  title?: string;
  /** The Projects row. */
  sharing?: SharingConfig;
  /** Start of the actions row, e.g. the All / Only switch. */
  footerStart?: ReactNode;
}

export function VariableEditModal({
  isOpen,
  onClose,
  variable,
  onSave,
  showRotation = false,
  availableTags,
  onCreateTag,
  protectedEnvironments,
  allowedEnvironments,
  notice,
  title = "Edit Variable",
  sharing,
  footerStart,
}: VariableEditModalProps) {
  const initialData: Partial<VariableFormData> | undefined = variable
    ? {
        key: variable.key,
        value: "", // Empty for security - user must re-enter to change
        description: variable.description || "",
        environments: variable.environments as Environment[],
        isSensitive: variable.isSensitive,
        rotationFrequencyDays: variable.rotationFrequencyDays,
        tagIds: variable.tagIds,
      }
    : undefined;

  const handleSubmit = async (data: VariableFormData) => {
    if (!variable) return;
    await onSave(variable._id, data);
    onClose();
  };

  return (
    <DrawerPanel isOpen={isOpen} onClose={onClose} title={title}>
      {notice}
      {initialData && (
        // Keyed by the variable so switching rows remounts the form with the
        // new initial data instead of syncing it through an effect.
        <VariableForm
          key={variable?._id}
          initialData={initialData}
          onSubmit={handleSubmit}
          onCancel={onClose}
          submitLabel="Update Variable"
          isEditing
          showRotation={showRotation}
          availableTags={availableTags}
          onCreateTag={onCreateTag}
          protectedEnvironments={protectedEnvironments}
          allowedEnvironments={allowedEnvironments}
          sharing={sharing}
          footerStart={footerStart}
        />
      )}
    </DrawerPanel>
  );
}
