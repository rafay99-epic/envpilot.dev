"use client";

import { useId, useState, type ReactNode } from "react";
import { useAction } from "convex/react";
import { toast } from "sonner";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Modal } from "@/components/ui";
import {
  VariableEditModal,
  type VariableFormData,
} from "@/components/variables";
import { Segmented } from "@/components/variables/projects-field";
import {
  useProtection,
  useSharedActions,
  useSharedForProject,
  useSharedPicker,
} from "@/hooks";
import {
  getProtectedEnvironmentError,
  sanitizeConvexError,
} from "@/lib/error-messages";
import {
  reachWithout,
  sameMembers,
  sharedDeleteOptions,
  sameReach,
  toReachArg,
  type Reach,
  type SharedRow,
} from "@/lib/shared-variables";
import type { Variable } from "./types";

/**
 * Edit, delete and "use shared value" for shared variables, opened from the
 * project's variables list. Every write goes through features/shared, which
 * checks the caller's rights in every project the row reaches. A write a
 * protected environment refuses is offered as a change request against the
 * org's shared holder, like any protected write.
 */

type ProposeArgs = { kind: "update" | "delete"; reach?: Reach };

/** Toast for a refused protected write, with the proposal as its action. */
function useProposeOnProtected(projectId: Id<"projects"> | undefined) {
  const { proposeChange } = useSharedActions();
  const holderId = useSharedForProject(projectId)?.holderId ?? null;

  return (error: unknown, row: SharedRow, args: ProposeArgs): boolean => {
    const blocked = getProtectedEnvironmentError(error);
    if (!blocked || !holderId) return false;
    toast.error(blocked.message, {
      action: {
        label: args.kind === "delete" ? "Propose deletion" : "Propose change",
        onClick: () => {
          void proposeChange({
            projectId: holderId,
            resourceType: "variable",
            kind: args.kind,
            targetId: row.variableId,
            payload: JSON.stringify(
              args.reach === undefined ? {} : { reach: args.reach }
            ),
            label: row.key,
            source: "web",
          })
            .then(() => toast.success("Sent for approval."))
            .catch((err: unknown) => toast.error(sanitizeConvexError(err)));
        },
      },
    });
    return true;
  };
}

/** Edit drawer for a shared row: Projects toggles and the All / Only switch. */
export function SharedVariableEditDialog({
  variable,
  onClose,
  projectId,
  projectName,
  organizationId,
  canCreateVariable,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
  organizationId: Id<"organizations"> | undefined;
  canCreateVariable: boolean;
}) {
  const row = variable?.shared ?? null;
  const { update, setReach } = useSharedActions();
  const protection = useProtection(row ? projectId : undefined);
  const picker = useSharedPicker(row ? organizationId : undefined);
  const proposeOnProtected = useProposeOnProtected(row ? projectId : undefined);
  // Remembered per row, so opening another row starts from its default:
  // every project when the caller may edit them all, else only this one.
  const [picked, setPicked] = useState<{
    id: string;
    scope: "all" | "this";
  } | null>(null);
  const scope =
    picked && picked.id === row?.variableId
      ? picked.scope
      : row?.canEdit === false
        ? "this"
        : "all";

  const handleSave = async (
    _variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => {
    if (!row || !projectId) return;
    const fieldsChanged =
      data.value !== "" ||
      data.description !== (row.description ?? "") ||
      data.isSensitive !== row.isSensitive ||
      !sameMembers(data.environments, row.environments);
    const reach = data.reach ?? row.reach;
    const reachChanged = scope === "all" && !sameReach(reach, row.reach);

    // An own value without a new one starts from the shared value, which
    // only someone who may reveal it here can copy.
    if (scope === "this" && data.value === "" && !row.canReveal) {
      const message = `Enter a value to give ${projectName} its own.`;
      toast.error(message);
      throw new Error(message);
    }

    try {
      if (fieldsChanged || scope === "this") {
        const result = await update({
          variableId: row.variableId,
          viaProjectId: projectId,
          value: data.value || undefined,
          environments: data.environments,
          description: data.description,
          isSensitive: data.isSensitive,
          scope,
        });
        if ("requested" in result) {
          toast.success("Sent for approval.");
          return;
        }
      }
      if (reachChanged) {
        await setReach({
          variableId: row.variableId,
          reach: toReachArg(reach),
        });
      }
      toast.success(
        scope === "this"
          ? `${projectName} now has its own value.`
          : reach === "all"
            ? "Updated in every project."
            : `Updated in ${reach.length} projects.`
      );
    } catch (error) {
      if (proposeOnProtected(error, row, { kind: "update", reach })) return;
      const message = sanitizeConvexError(error);
      toast.error(message);
      throw new Error(message);
    }
  };

  return (
    <VariableEditModal
      isOpen={row !== null}
      onClose={onClose}
      title={row ? `Edit ${row.key}` : undefined}
      variable={
        row
          ? {
              _id: row.variableId,
              key: row.key,
              description: row.description,
              environments: row.environments,
              isSensitive: row.isSensitive,
            }
          : null
      }
      onSave={handleSave}
      protectedEnvironments={protection?.environments}
      allowedEnvironments={protection?.allowedEnvironments}
      sharing={
        row && projectId
          ? {
              projects: picker ?? [],
              currentProjectId: projectId,
              initialReach: row.reach,
              right: "canWrite",
              lockCurrent: false,
              disabled: scope === "this",
              hint: "Turn a project off to stop sharing with it. Turn one on to add it.",
            }
          : undefined
      }
      footerStart={
        row && (
          <Segmented
            label="Which projects this edit changes"
            value={scope}
            onChange={(value) =>
              setPicked({ id: row.variableId, scope: value })
            }
            options={[
              {
                value: "all",
                label: `All ${row.reachedProjects.length} projects`,
                disabled: !row.canEdit,
              },
              {
                value: "this",
                label: `Only ${projectName}`,
                disabled: !canCreateVariable,
              },
            ]}
          />
        )
      }
    />
  );
}

/**
 * Delete for a shared row: remove it from this project only (default) or
 * delete it from every project it reaches, which asks for the key.
 */
export function SharedVariableDeleteDialog({
  variable,
  onClose,
  projectId,
  projectName,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
}) {
  const row = variable?.shared ?? null;
  const { remove, removeFromProject } = useSharedActions();
  const proposeOnProtected = useProposeOnProtected(row ? projectId : undefined);
  const [pickedEverywhere, setEverywhere] = useState(false);
  const [typed, setTyped] = useState("");
  const [isWorking, setIsWorking] = useState(false);
  const fieldId = useId();

  const close = () => {
    setEverywhere(false);
    setTyped("");
    onClose();
  };

  if (!row || !projectId) return null;

  const count = row.reachedProjects.length;
  const others = row.reachedProjects
    .filter((project) => project._id !== projectId)
    .map((project) => project.name);
  const options = sharedDeleteOptions(row, projectId);
  // Only the choices the caller's rights allow are shown.
  const everywhere =
    options.deleteAll && (pickedEverywhere || !options.removeHere);
  const confirmLabel = everywhere
    ? `Delete from all ${count} projects`
    : `Remove from ${projectName}`;
  const ready = !everywhere || typed === row.key;

  const handleConfirm = async () => {
    if (!ready) return;
    setIsWorking(true);
    try {
      if (everywhere) {
        await remove({ variableId: row.variableId });
        toast.success(`${row.key} deleted from ${count} projects.`);
      } else {
        await removeFromProject({
          variableId: row.variableId,
          projectId,
        });
        toast.success(`${row.key} removed from ${projectName}.`);
      }
      close();
    } catch (error) {
      const proposed = everywhere
        ? proposeOnProtected(error, row, { kind: "delete" })
        : proposeOnProtected(error, row, {
            kind: "update",
            reach: reachWithout(row, projectId),
          });
      if (proposed) close();
      else toast.error(sanitizeConvexError(error));
    }
    setIsWorking(false);
  };

  return (
    <Modal
      isOpen
      onClose={close}
      title={`delete ${row.key}?`}
      size="md"
      variant="danger"
      headerClassName="border-danger-line bg-danger-soft text-danger"
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          This value is shared by {count} projects.
        </p>
        <div role="radiogroup" aria-label="Delete from" className="space-y-2">
          {options.removeHere && (
            <Choice
              name={fieldId}
              checked={!everywhere}
              onSelect={() => setEverywhere(false)}
              title={`Remove from ${projectName} only`}
              detail={
                others.length > 0
                  ? `${others.join(", ")} ${others.length === 1 ? "keeps" : "keep"} it.`
                  : "No other project uses it, so it moves to trash."
              }
            />
          )}
          {options.deleteAll && (
            <Choice
              name={fieldId}
              checked={everywhere}
              onSelect={() => setEverywhere(true)}
              title={`Delete from all ${count} projects`}
              detail="Moves to trash for 7 days. Type the key to confirm."
            />
          )}
        </div>

        {everywhere && (
          <div>
            <label htmlFor={fieldId} className="block text-xs text-ink-subtle">
              Type <span className="font-mono text-ink">{row.key}</span> to
              confirm
            </label>
            <input
              id={fieldId}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={row.key}
              className="mt-1.5 block w-full rounded-lg border px-3 py-2 font-mono text-sm focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong border-line bg-surface-raised text-ink placeholder-ink-faint"
            />
          </div>
        )}

        <DialogActions
          onCancel={close}
          onConfirm={handleConfirm}
          disabled={isWorking || !ready}
          tone="danger"
        >
          {isWorking ? "Working..." : confirmLabel}
        </DialogActions>
      </div>
    </Modal>
  );
}

/**
 * Rejoin the shared value: this project's own value for the key goes to
 * trash. Opened from the "Use shared value" row action.
 */
export function UseSharedValueDialog({
  variable,
  onClose,
  projectId,
  projectName,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
}) {
  const row = variable?.overrides ?? null;
  const { revertToShared } = useSharedActions();
  const proposeDelete = useAction(
    api.features.changeRequests.actions.createVariableChange
  );
  const [isWorking, setIsWorking] = useState(false);

  if (!variable || !row || !projectId) return null;

  const others = row.reachedProjects.length - 1;
  const ownId = variable._id;

  const handleConfirm = async () => {
    setIsWorking(true);
    try {
      await revertToShared({ projectId, variableId: row.variableId });
      toast.success(`${projectName} uses the shared ${row.key} again.`);
      onClose();
    } catch (error) {
      const blocked = getProtectedEnvironmentError(error);
      if (blocked) {
        onClose();
        toast.error(blocked.message, {
          action: {
            label: "Propose change",
            onClick: () => {
              void proposeDelete({
                projectId,
                kind: "delete",
                variableId: ownId,
                source: "web",
              })
                .then(() => toast.success("Sent for approval."))
                .catch((err: unknown) => toast.error(sanitizeConvexError(err)));
            },
          },
        });
      } else {
        toast.error(sanitizeConvexError(error));
      }
    }
    setIsWorking(false);
  };

  return (
    <Modal isOpen onClose={onClose} title="use the shared value again?">
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          {projectName} has its own {row.key}.{" "}
          {others > 0
            ? `The other ${others} ${others === 1 ? "project shares" : "projects share"} one value.`
            : ""}
        </p>
        <Choice
          name="use-shared-value"
          checked
          onSelect={() => {}}
          title={`Switch ${projectName} to the shared value`}
          detail={`${projectName}'s own value goes to trash for 7 days.`}
        />
        <DialogActions
          onCancel={onClose}
          onConfirm={handleConfirm}
          disabled={isWorking}
          tone="default"
        >
          {isWorking ? "Working..." : "Use shared value"}
        </DialogActions>
      </div>
    </Modal>
  );
}

/** A radio card, as in the delete modal's two choices. */
function Choice({
  name,
  checked,
  onSelect,
  title,
  detail,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  detail: string;
}) {
  return (
    <label
      className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2.5 ${checked ? "border-line-strong bg-surface-raised" : "border-line"}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onSelect}
        className="mt-0.5 h-4 w-4 accent-accent"
      />
      <span>
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="block text-xs text-ink-subtle">{detail}</span>
      </span>
    </label>
  );
}

const TONE = {
  danger:
    "border-danger-line text-danger hover:bg-danger-soft focus-visible:outline-danger",
  default:
    "border-line-strong text-ink hover:bg-surface-hover focus-visible:outline-line-strong",
};

/** Cancel plus the confirm button, styled like ConfirmDialog's. */
function DialogActions({
  onCancel,
  onConfirm,
  disabled,
  tone,
  children,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  disabled: boolean;
  tone: keyof typeof TONE;
  children: ReactNode;
}) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <button
        type="button"
        onClick={onCancel}
        className="rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors border-line text-ink-muted hover:bg-surface-hover"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={onConfirm}
        disabled={disabled}
        className={`rounded-lg border bg-transparent px-3.5 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${TONE[tone]}`}
      >
        {children}
      </button>
    </div>
  );
}
