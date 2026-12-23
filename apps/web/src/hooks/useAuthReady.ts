"use client";

import { useConvexAuth } from "convex/react";

/**
 * True once the session token is attached to the Convex socket. The dashboard
 * renders before that, so a query that needs the caller would run without one:
 * it throws "Unauthenticated", or answers with nothing and flashes an empty
 * state. Skip the query until this is true.
 */
export function useAuthReady(): boolean {
  const { isLoading, isAuthenticated } = useConvexAuth();
  return !isLoading && isAuthenticated;
}
