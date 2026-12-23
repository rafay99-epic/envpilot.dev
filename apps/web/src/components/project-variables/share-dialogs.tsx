"use client";

import { useState } from "react";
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
  // The last variable shared, so the drawer keeps its content while it
  // slides out after close.
  const [shown, setShown] = useState(sharingVariable);
  if (sharingVariable && sharingVariable !== shown) setShown(sharingVariable);
  const current = sharingVariable ?? shown;

  if (!current || !projectId || !organizationId) return null;

  return (
    <ShareSecretDrawer
      isOpen={sharingVariable !== null}
      onClose={onCloseSharingVariable}
      variable={current}
      organizationId={organizationId}
      projectId={projectId}
      onRevealValue={async () => {
        if (!current.vaultRef) return null;
        try {
          return await revealSecret(current.vaultRef);
        } catch {
          return null;
        }
      }}
    />
  );
}
