"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { useAuthReady } from "./useAuthReady";
import { Id } from "@convex/_generated/dataModel";

/**
 * Hook for dashboard projects - returns all projects accessible to the current user
 * Filters by project membership for non-admin users.
 *
 * Deliberately the stats-free list: no consumer renders `variableCount`, and
 * the counted variant reads up to 500 variable docs per project and re-runs on
 * every variable write in the org.
 */
export function useProjects(
  organizationId: Id<"organizations"> | undefined,
  userId?: Id<"users">
) {
  const projects = useQuery(
    api.features.projects.queries.listByOrganization,
    // Identity is derived server-side from the attached JWT; `userId` gates the
    // query until the current user is known (auth ready).
    organizationId && userId ? { organizationId } : "skip"
  );

  return {
    projects: projects ?? [],
    isLoading: organizationId ? projects === undefined : false,
  };
}

/**
 * Hook for dashboard statistics
 */
export function useDashboardStats(
  organizationId: Id<"organizations"> | undefined
) {
  const authReady = useAuthReady();
  const stats = useQuery(
    api.features.dashboard.dashboard.getStats,
    organizationId && authReady ? { organizationId } : "skip"
  );

  return {
    stats: stats ?? null,
    isLoading: organizationId ? stats === undefined : false,
  };
}

/**
 * Hook for recent activity on the dashboard. Access-gated: requires the
 * current Convex user id; developers only see activity for projects they are
 * assigned to.
 */
export function useRecentActivity(
  organizationId: Id<"organizations"> | undefined,
  userId: Id<"users"> | undefined
) {
  const activity = useQuery(
    api.features.dashboard.dashboard.getRecentActivity,
    // Identity is derived server-side from the attached JWT; `userId` gates the
    // query until the current user is known (auth ready).
    organizationId && userId ? { organizationId } : "skip"
  );

  return {
    activity: activity ?? [],
    isLoading: organizationId && userId ? activity === undefined : false,
  };
}

/**
 * Hook for recent projects on the dashboard
 */
export function useRecentProjects(
  organizationId: Id<"organizations"> | undefined
) {
  const authReady = useAuthReady();
  const projects = useQuery(
    api.features.dashboard.dashboard.getRecentProjects,
    organizationId && authReady ? { organizationId } : "skip"
  );

  return {
    projects: projects ?? [],
    isLoading: organizationId ? projects === undefined : false,
  };
}

/**
 * Hook for team members quick view
 */
export function useTeamMembersQuickView(
  organizationId: Id<"organizations"> | undefined
) {
  const authReady = useAuthReady();
  const members = useQuery(
    api.features.dashboard.dashboard.getTeamMembers,
    organizationId && authReady ? { organizationId } : "skip"
  );

  return {
    members: members ?? [],
    isLoading: organizationId ? members === undefined : false,
  };
}

/**
 * Hook for dashboard analytics data
 */
export function useAnalytics(
  organizationId: Id<"organizations"> | undefined,
  daysBack?: number
) {
  const authReady = useAuthReady();
  const analytics = useQuery(
    api.features.dashboard.dashboard.getAnalytics,
    organizationId && authReady ? { organizationId, daysBack } : "skip"
  );

  return {
    analytics: analytics ?? null,
    isLoading: organizationId ? analytics === undefined : false,
  };
}

/**
 * Hook for onboarding status
 */
export function useOnboardingStatus(
  organizationId: Id<"organizations"> | undefined
) {
  const authReady = useAuthReady();
  const status = useQuery(
    api.features.dashboard.dashboard.getOnboardingStatus,
    organizationId && authReady ? { organizationId } : "skip"
  );

  return {
    status: status ?? null,
    isLoading: organizationId ? status === undefined : false,
  };
}
