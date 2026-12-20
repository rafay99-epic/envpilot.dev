"use client";

import type { PaginationStatus } from "convex/react";
import type { Id } from "@convex/_generated/dataModel";
import { TerminalLoading } from "@/components/dashboard/terminal-ui";
import { AnimatedList } from "@/components/dashboard/animated-list";
import { VariableListItem } from "@/components/variables";
import { OwnValuePill, SharedPill } from "@/components/variables/shared-pills";
import type { Tag } from "@/hooks";
import {
  canEditOnlyHere,
  reachesOnlyOne,
  sharedDeleteOptions,
  type SharedRow,
} from "@/lib/shared-variables";
import { VariablesEmptyState } from "./variables-empty-state";
import type { Variable, VariableCapabilities } from "./types";

// The variable rows themselves, with their loading, empty and load-more states.
// Shared rows sit inline: they differ only by their pill and which actions
// their per-row rights allow.
export function VariablesList({
  variables,
  projectId,
  projectName,
  tagsById,
  selectedIds,
  revealedValues,
  revealingIds,
  isLoading,
  isSearching,
  searchTerm,
  status,
  onLoadMore,
  capabilities,
  onEdit,
  onDelete,
  onViewHistory,
  onReveal,
  onShare,
  onUseShared,
  onToggleSelect,
}: {
  variables: Variable[];
  projectId: Id<"projects"> | undefined;
  projectName: string;
  tagsById: Map<string, Tag>;
  selectedIds: Set<string>;
  revealedValues: Record<string, string>;
  revealingIds: Set<string>;
  isLoading: boolean;
  isSearching: boolean;
  searchTerm: string;
  status: PaginationStatus;
  onLoadMore: (numItems: number) => void;
  capabilities: VariableCapabilities;
  onEdit: (variable: Variable) => void;
  onDelete: (variable: Variable) => void;
  onViewHistory: (variable: Variable) => void;
  onReveal: (variable: Variable) => void;
  onShare: (variable: Variable) => void;
  onUseShared: (variable: Variable) => void;
  onToggleSelect: (variableId: string) => void;
}) {
  const { canCreateVariable, canUpdateVariable, canDeleteVariable, canShare } =
    capabilities;

  return (
    <div className="divide-y divide-line">
      {isLoading ? (
        <TerminalLoading />
      ) : variables.length === 0 ? (
        <VariablesEmptyState
          isSearching={isSearching}
          searchTerm={searchTerm}
          canCreateVariable={canCreateVariable}
        />
      ) : (
        <>
          <AnimatedList className="divide-y divide-line">
            {variables.map((variable) => {
              const { shared, overrides } = variable;
              return (
                <VariableListItem
                  key={variable._id}
                  variable={{
                    ...variable,
                    tags: variable.tagIds?.flatMap((id) => {
                      const tag = tagsById.get(id);
                      return tag
                        ? [{ _id: tag._id, name: tag.name, color: tag.color }]
                        : [];
                    }),
                  }}
                  onEdit={() => onEdit(variable)}
                  onDelete={() => onDelete(variable)}
                  onViewHistory={() => onViewHistory(variable)}
                  // A shared value the caller may not read here has no ref.
                  onReveal={
                    variable.vaultRef ? () => onReveal(variable) : undefined
                  }
                  revealedValue={revealedValues[variable._id] ?? null}
                  isRevealing={revealingIds.has(variable._id)}
                  // A shared row: editing it for every project follows the
                  // server's canEdit (project.variables.update in each one; a
                  // per-variable grant is not enough). "Only this project"
                  // needs this project's role right, never a grant.
                  canEdit={
                    shared
                      ? shared.canEdit ||
                        (!reachesOnlyOne(shared) &&
                          canEditOnlyHere(shared, variable.ownOverlaps, {
                            canCreate: canCreateVariable,
                            canUpdate: canUpdateVariable,
                          }))
                      : canUpdateVariable || variable.permission === "write"
                  }
                  canDelete={
                    shared ? offersDelete(shared, projectId) : canDeleteVariable
                  }
                  permissionLevel={
                    shared ? null : (variable.permission ?? null)
                  }
                  onShare={
                    canShare && !shared ? () => onShare(variable) : undefined
                  }
                  badge={
                    shared ? (
                      <SharedPill row={shared} projectName={projectName} />
                    ) : overrides ? (
                      <OwnValuePill rows={overrides} projectId={projectId} />
                    ) : undefined
                  }
                  // The server says whether handing this own row back would
                  // go through (narrow needs write on it, trash needs delete).
                  onUseShared={
                    overrides?.every((row) => row.canRevert)
                      ? () => onUseShared(variable)
                      : undefined
                  }
                  showCheckbox={canDeleteVariable && !shared}
                  isSelected={selectedIds.has(variable._id)}
                  onToggleSelect={() => onToggleSelect(variable._id)}
                />
              );
            })}
          </AnimatedList>
          {!isSearching &&
            (status === "CanLoadMore" || status === "LoadingMore") && (
              <div className="flex justify-center border-t px-6 py-4 border-line">
                <button
                  onClick={() => onLoadMore(50)}
                  disabled={status === "LoadingMore"}
                  className="inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50 border-line bg-surface-raised text-ink-muted hover:bg-surface-hover"
                >
                  {status === "LoadingMore" ? "Loading..." : "Load more"}
                </button>
              </div>
            )}
        </>
      )}
    </div>
  );
}

/** A shared row gets a delete button when the modal has a choice to offer. */
function offersDelete(
  row: SharedRow,
  projectId: Id<"projects"> | undefined
): boolean {
  if (!projectId) return false;
  const { removeHere, deleteAll } = sharedDeleteOptions(row, projectId);
  return removeHere || deleteAll;
}
