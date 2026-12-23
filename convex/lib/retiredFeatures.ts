/**
 * Feature keys that no longer have any code behind them.
 *
 * Dropping a key from SEED_FEATURES stops it being re-seeded but does NOT
 * delete the row that is already there: seed-feature-registry upserts, it
 * never prunes. Every registry and tier listing, and the resolver, skip
 * these from the deploy that retires them, so they never render as dials
 * that control nothing nor resolve to a value. `purge-retired-features`
 * (manual, admin panel) then deletes the rows and their tier overrides as
 * pure cleanup.
 */
export const RETIRED_FEATURE_KEYS: readonly string[] = [
  // Behavioral anomaly detection: shipped April 2026, deleted July 2026
  // (commit 8615b7b5). The engine, tables, admin console and crons are all
  // gone; only these registry rows survived the removal.
  "anomaly_detection",
  "anomaly_detection_limit",
  // Per-group shared variables (PR #187), replaced by one holder per
  // organization and the single shared_variables_limit.
  "workspaces",
  "max_workspaces",
  "max_projects_per_workspace",
  "max_workspaces_per_project",
  "max_variables_per_workspace",
];

export function isRetiredFeatureKey(key: string): boolean {
  return RETIRED_FEATURE_KEYS.includes(key);
}
