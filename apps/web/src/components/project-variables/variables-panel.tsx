"use client";

import { useState, useEffect } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { BulkJobStatusLine } from "@/components/variables/BulkJobStatusLine";
import { useSharedForProject, type Tag } from "@/hooks";
import {
  matchesSearch,
  matchesSharingFilter,
  mergeSharedRows,
  sharedToListable,
  type SharingFilter,
} from "@/lib/shared-variables";
import { BulkActionBar } from "./bulk-action-bar";
import { VariablesPanelBody } from "./variables-panel-body";
import { VariablesPanelHeader } from "./variables-panel-header";
import { VariablesSearchInput } from "./variables-search-input";
import type { Variable, VariableCapabilities } from "./types";

// Search box, the variables panel itself, and the multi-select bar. Owns the
// list source (paginated query or server search, plus the shared rows that
// reach this project) and the client-side filters.
export function VariablesPanel({
  projectId,
  projectName,
  organizationId,
  convexUserId,
  tags,
  selectedEnvironment,
  selectedTags,
  sharingFilter,
  capabilities,
  onCreate,
  onExport,
  onImport,
  onEditVariable,
  onDeleteVariable,
  onViewHistory,
  onShareVariable,
  onUseShared,
}: {
  projectId: Id<"projects"> | undefined;
  projectName: string;
  organizationId: Id<"organizations"> | undefined;
  convexUserId: Id<"users"> | undefined;
  tags: Tag[];
  selectedEnvironment: string;
  selectedTags: string[];
  sharingFilter: SharingFilter;
  capabilities: VariableCapabilities;
  onCreate: () => void;
  onExport: () => void;
  onImport: () => void;
  onEditVariable: (variable: Variable) => void;
  onDeleteVariable: (variable: Variable) => void;
  onViewHistory: (variable: Variable) => void;
  onShareVariable: (variable: Variable) => void;
  onUseShared: (variable: Variable) => void;
}) {
  const { canCreateVariable, canAddVariable } = capabilities;

  // Convex cursor pagination: `results` accumulates every loaded page.
  // All downstream filtering (env tab, tags), reveal, and per-variable
  // access flags operate over this accumulated array, unchanged.
  const {
    results: rawVariables,
    status: variablesStatus,
    loadMore: loadMoreVariables,
  } = usePaginatedQuery(
    api.features.variables.queries.listWithAccessPaginated,
    // Identity is derived server-side from the attached JWT; `convexUserId`
    // gates the query until the current user is known (auth ready).
    projectId && convexUserId ? { projectId } : "skip",
    { initialNumItems: 50 }
  );
  const isLoadingVariables = variablesStatus === "LoadingFirstPage";
  const variables = rawVariables as Variable[];

  // Per-project search: 300ms debounce (useGlobalSearch pattern). A non-empty
  // term switches the list source to the server-side searchInProject query
  // (COMPLETE — every active variable, not just loaded pages); empty term
  // falls back to the paginated list exactly as before.
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);
  const trimmedSearch = debouncedSearch.trim();
  const isSearching = trimmedSearch.length >= 1;
  const searchData = useQuery(
    api.features.variables.queries.searchInProject,
    // Identity is derived server-side; gate until user + project known and a
    // term is present. The env tab composes as the `environment` arg.
    projectId && convexUserId && isSearching
      ? {
          projectId,
          searchTerm: trimmedSearch,
          environment:
            selectedEnvironment === "all" ? undefined : selectedEnvironment,
        }
      : "skip"
  );
  const isSearchLoading = isSearching && searchData === undefined;

  // Search mode swaps the source to server results (already env-filtered by
  // the `environment` arg); the paginated list keeps client-side env filtering.
  // Tag filtering stays client-side in both modes.
  const baseVariables = isSearching
    ? ((searchData?.results ?? []) as Variable[])
    : variables;
  // Bulk targets are the own rows on screen now: search results while a
  // search is active, else the loaded pages.
  const selectableIds = ownRowIds(baseVariables);
  const listLoading = isSearching ? isSearchLoading : isLoadingVariables;
  const { merged, sharedLoading } = useWithSharedRows(
    convexUserId ? projectId : undefined,
    baseVariables,
    isSearching ? trimmedSearch : "",
    tags
  );
  const filteredVariables = filterRows(merged, {
    environment: selectedEnvironment,
    tagIds: selectedTags,
    sharing: sharingFilter,
  });
  // The Shared and Own value filters read forProject; until it lands an
  // empty result would look like the project has none.
  const showListLoading =
    listLoading || (sharingFilter !== null && sharedLoading);

  return (
    <>
      <VariablesSearchInput
        value={searchTerm}
        onChange={setSearchTerm}
        isLoading={isSearchLoading}
      />

      <div className="rounded-xl border border-line bg-surface">
        <VariablesPanelHeader
          count={filteredVariables.length}
          isSearching={isSearching}
          searchTerm={trimmedSearch}
          truncated={searchData?.truncated}
          selectedEnvironment={selectedEnvironment}
          canCreateVariable={canCreateVariable}
          canAddVariable={canAddVariable}
          onExport={onExport}
          onImport={onImport}
          onCreate={onCreate}
        />

        <VariablesPanelBody
          projectId={projectId}
          projectName={projectName}
          organizationId={organizationId}
          variables={filteredVariables}
          tags={tags}
          isLoading={showListLoading}
          isSearching={isSearching}
          searchTerm={trimmedSearch}
          status={variablesStatus}
          onLoadMore={loadMoreVariables}
          capabilities={capabilities}
          onEdit={onEditVariable}
          onDelete={onDeleteVariable}
          onViewHistory={onViewHistory}
          onShare={onShareVariable}
          onUseShared={onUseShared}
        />

        {/* Pinned to the panel's bottom edge, inside its border. Renders null
            when nothing is running, and because it lives here rather than
            above the panel it never pushes the table down on appear or leave
            a gap on finish. The rows landing directly above it are the
            confirmation that the batch committed. */}
        <BulkJobStatusLine projectId={projectId} />
      </div>

      <BulkActionBar
        projectId={projectId}
        organizationId={organizationId}
        selectableIds={selectableIds}
        listLoading={listLoading}
        // Bulk actions act on this project's own rows only.
        visibleVariableIds={filteredVariables.flatMap((v) =>
          v.shared ? [] : [v._id]
        )}
      />
    </>
  );
}

/**
 * The list's client-side filters: sharing (Shared / Own value), environment
 * tab, and tags (OR within the selection).
 */
function filterRows(
  rows: readonly Variable[],
  filters: { environment: string; tagIds: string[]; sharing: SharingFilter }
): Variable[] {
  const tagIds = new Set(filters.tagIds);
  return rows.filter(
    (row) =>
      matchesSharingFilter(row, filters.sharing, filters.environment) &&
      (filters.environment === "all" ||
        row.environments.includes(filters.environment)) &&
      (tagIds.size === 0 || (row.tagIds ?? []).some((id) => tagIds.has(id)))
  );
}

/**
 * This project's rows plus the shared rows that reach it, as one list. A
 * search term also filters the shared rows by key, description and tag
 * name, as the server does for own ones.
 */
function useWithSharedRows(
  projectId: Id<"projects"> | undefined,
  own: Variable[],
  searchTerm: string,
  tags: readonly Tag[]
): { merged: Variable[]; sharedLoading: boolean } {
  const data = useSharedForProject(projectId);
  const tagName = new Map(tags.map((tag) => [tag._id, tag.name]));
  const shared = (data?.rows ?? []).filter((row) =>
    matchesSearch(
      row,
      searchTerm,
      (row.tagIds ?? []).flatMap((id) => tagName.get(id) ?? [])
    )
  );
  return {
    merged: mergeSharedRows<Variable>(own, shared, sharedToListable),
    // Skipped (no project yet) is not loading: nothing is coming.
    sharedLoading: projectId !== undefined && data === undefined,
  };
}

/**
 * Rows a bulk action may target: this project's own rows currently listed
 * (search results or loaded pages). A shared row never is, including one
 * that stopped reaching this project after it was selected.
 */
function ownRowIds(listed: readonly Variable[]): ReadonlySet<string> {
  return new Set(listed.map((variable) => variable._id));
}
