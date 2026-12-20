import type { Id } from "@convex/_generated/dataModel";
import type { SharedRow } from "@/lib/shared-variables";

// Row shape the project variables list, its dialogs, and the page all share.
export interface Variable {
  _id: Id<"environmentVariables">;
  key: string;
  description?: string;
  environments: string[];
  isSensitive: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  vaultRef?: string;
  permission?: "read" | "write" | null;
  rotationFrequencyDays?: number;
  expiresAt?: number;
  rotationStatus?: "active" | "expiring_soon" | "expired";
  tagIds?: string[];
  /** Set on a shared row (it lives on the org's shared holder). */
  shared?: SharedRow;
  /** On a shared row: environments this project's own rows for the key cover. */
  ownEnvironments?: string[];
  /** On this project's own value: every shared row it shadows (never empty). */
  overrides?: SharedRow[];
}

export interface VersionRecord {
  _id: Id<"variableVersions">;
  version: number;
  description?: string;
  environments: string[];
  changeReason?: string;
  createdAt: number;
  changedByUser: { name?: string; email: string } | null;
}

// The variable-related capability flags the panel and its children gate on.
export interface VariableCapabilities {
  canCreateVariable: boolean;
  canAddVariable: boolean;
  canUpdateVariable: boolean;
  canDeleteVariable: boolean;
  canShare: boolean;
}
