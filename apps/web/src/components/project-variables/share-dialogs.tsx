"use client";

import type { Id } from "@convex/_generated/dataModel";
import { ShareSecretDrawer } from "@/components/variables";
import { useRevealSecret } from "@/hooks/useRevealSecret";
import type { Variable } from "./types";

// The one-off secret share drawer (secure link) for a project variable.
export function ShareDialogs({
  sharingVariable,
  onCloseSharingVariable,
  projectId,
  organizationId,
}: {
  sharingVariable: Variable | null;
  onCloseSharingVariable: () => void;
  projectId: Id<"projects"> | undefined;
  organizationId: Id<"organizations"> | undefined;
}) {
  const revealSecret = useRevealSecret();

  if (!sharingVariable || !projectId || !organizationId) return null;

  return (
    <ShareSecretDrawer
      isOpen
      onClose={onCloseSharingVariable}
      variable={sharingVariable}
      organizationId={organizationId}
      projectId={projectId}
      onRevealValue={async () => {
        if (!sharingVariable.vaultRef) return null;
        try {
          return await revealSecret(sharingVariable.vaultRef);
        } catch {
          return null;
        }
      }}
    />
  );
}
