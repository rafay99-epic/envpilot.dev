import type { ReactNode } from "react";

/**
 * The tier-cap part of a drawer's sharing config: a shared pick waits while
 * the cap is unknown, and is blocked, with a notice, once it is reached.
 */
export function sharedLimitSharing(
  limit: { used: number; max: number | null } | undefined
): { sharedPending: boolean; sharedBlocked?: string; notice?: ReactNode } {
  if (limit === undefined) return { sharedPending: true };
  if (limit.max === null || limit.used < limit.max) {
    return { sharedPending: false };
  }
  return {
    sharedPending: false,
    sharedBlocked:
      "Shared variable limit reached. Upgrade your plan to share more.",
    notice: (
      <p className="rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning">
        Shared variable limit reached ({limit.used}/{limit.max}). Upgrade your
        plan to share more.
      </p>
    ),
  };
}
