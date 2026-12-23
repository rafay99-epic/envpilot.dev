"use client";

import { useEffect } from "react";
import { usePaginatedQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { OrgVariable } from "@/lib/org-variables";

const PAGE_SIZE = 200;

/**
 * Every variable the caller can see in the organization. The server returns
 * them project by project, so all pages are loaded: searching, sorting and
 * "nothing here" are only true for the whole list.
 */
export function useOrgVariables(
  organizationId: Id<"organizations"> | undefined,
  ready: boolean
): { variables: OrgVariable[]; isLoading: boolean } {
  const { results, status, loadMore } = usePaginatedQuery(
    api.features.variables.queries.listOrgVariablesWithAccessPaginated,
    organizationId && ready ? { organizationId } : "skip",
    { initialNumItems: PAGE_SIZE }
  );
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [status, loadMore]);
  return { variables: results, isLoading: status !== "Exhausted" };
}
