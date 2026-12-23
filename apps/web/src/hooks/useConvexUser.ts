"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { useAuthReady } from "./useAuthReady";

/**
 * The signed-in user's Convex document (including _id) for membership-aware
 * queries. `workosId` only says that someone is signed in; whose row comes
 * back is decided by the session.
 */
export function useConvexUser(workosId: string | undefined) {
  const authReady = useAuthReady();
  const convexUser = useQuery(
    api.features.users.users.me,
    workosId && authReady ? {} : "skip"
  );

  return {
    convexUser: convexUser ?? null,
    convexUserId: convexUser?._id,
    isLoading: workosId ? convexUser === undefined : false,
  };
}
