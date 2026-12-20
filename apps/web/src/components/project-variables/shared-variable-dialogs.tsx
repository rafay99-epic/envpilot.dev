"use client";

import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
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
  listNames,
  otherSharingProjects,
  canEditOnlyHere,
  hasOwnValue,
  ownValueEnvironments,
  reachWithout,
  rotationChange,
  revertOutcome,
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
 * checks the caller's rights in every project the row reaches. Edits and
 * "Use shared value" come back `{ requested }` when a protected environment
 * applies, because the server files the change request itself. The delete
 * mutations refuse instead, so the delete modal offers the request.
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
  canUpdateVariable,
  showRotation,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
  organizationId: Id<"organizations"> | undefined;
  canCreateVariable: boolean;
  canUpdateVariable: boolean;
  /** The org's secret_rotation gate, as for every other variable. */
  showRotation: boolean;
}) {
  const row = variable?.shared ?? null;
  const { update } = useSharedActions();
  const protection = useProtection(row ? projectId : undefined);
  const picker = useSharedPicker(row ? organizationId : undefined);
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
    const rotation = showRotation
      ? rotationChange(row.rotationFrequencyDays, data.rotationFrequencyDays)
      : undefined;
    const fieldsChanged =
      rotation !== undefined ||
      data.value !== "" ||
      data.description !== (row.description ?? "") ||
      data.isSensitive !== row.isSensitive ||
      !sameMembers(data.environments, row.environments);
    const reach = data.reach ?? row.reach;
    const reachChanged = scope === "all" && !sameReach(reach, row.reach);

    const problem =
      scope === "this"
        ? ownValueProblem(row, variable?.ownOverlaps ?? [], data, projectName)
        : null;
    if (problem) {
      toast.error(problem);
      throw new Error(problem);
    }

    // Nothing changed: no write. (An unchanged "Only this project" would
    // otherwise copy the shared value into a new own row unasked.)
    if (!fieldsChanged && !reachChanged) return;

    // One write for the fields and the projects together, or one change
    // request when any project it reaches protects a touched environment.
    try {
      const result = await update({
        variableId: row.variableId,
        viaProjectId: projectId,
        value: data.value || undefined,
        environments:
          scope === "this"
            ? ownValueEnvironments(
                data.environments,
                row,
                variable?.ownOverlaps
              )
            : data.environments,
        description: data.description,
        isSensitive: data.isSensitive,
        rotationFrequencyDays: rotation,
        reach: reachChanged ? toReachArg(reach) : undefined,
        scope,
      });
      toast.success(
        "requested" in result
          ? "Sent for approval."
          : saveSummary(
              scope,
              reachChanged ? reach : row.reach,
              projectName,
              data.keptOwn ?? []
            )
      );
    } catch (error) {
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
              rotationFrequencyDays: row.rotationFrequencyDays ?? undefined,
            }
          : null
      }
      showRotation={showRotation}
      onSave={handleSave}
      protectedEnvironments={protection?.environments}
      allowedEnvironments={protection?.allowedEnvironments}
      sharing={
        row && projectId
          ? {
              projects: picker,
              currentProjectId: projectId,
              initialReach: row.reach,
              right: "canWrite",
              lockCurrent: false,
              disabled: scope === "this",
              hint: "Turn a project off to stop sharing with it. Turn one on to add it.",
              // Added projects with their own value keep it; the drawer
              // says so before the save instead of counting them in.
              checkClashes: { keepOnly: { since: row.reach } },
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
                disabled: !canEditOnlyHere(row, variable?.ownOverlaps, {
                  canCreate: canCreateVariable,
                  canUpdate: canUpdateVariable,
                }),
              },
            ]}
          />
        )
      }
    />
  );
}

/**
 * The success toast for a shared edit. It counts only the projects that
 * take the shared value: added projects that keep their own are named, not
 * counted.
 */
function saveSummary(
  scope: "all" | "this",
  reach: Reach,
  projectName: string,
  keptOwn: readonly { name: string }[]
): string {
  if (scope === "this") return `${projectName} now has its own value.`;
  const kept =
    keptOwn.length === 0
      ? ""
      : ` ${listNames(keptOwn.map((project) => project.name))} ${keptOwn.length === 1 ? "keeps its" : "keep their"} own value.`;
  if (reach === "all") {
    return `${keptOwn.length === 0 ? "Updated in every project." : "Updated in every other project."}${kept}`;
  }
  const taking = reach.length - keptOwn.length;
  return `Updated in ${Math.max(taking, 0)} ${taking === 1 ? "project" : "projects"}.${kept}`;
}

/**
 * Why "Only this project" cannot save, or null. The server writes one own
 * row, so a key this project splits across several own rows for these
 * environments has to be edited row by row. A NEW own value without a new
 * one starts from the shared value, which only someone who may reveal it
 * here can copy; an existing own value keeps its own.
 */
function ownValueProblem(
  row: SharedRow,
  ownOverlaps: readonly string[][],
  data: VariableFormData,
  projectName: string
): string | null {
  if (ownOverlaps.length > 1) {
    return `${projectName} already has ${ownOverlaps.length} own values for ${row.key} in these environments. Edit those rows directly.`;
  }
  if (data.value === "" && !row.canReveal && !hasOwnValue(row, ownOverlaps)) {
    return `Enter a value to give ${projectName} its own.`;
  }
  return null;
}

/**
 * State and write behind the shared delete modal. Only the choices the
 * caller's rights allow are offered; removing the last project is a delete.
 */
function useSharedDelete(
  row: SharedRow | null,
  projectId: Id<"projects"> | undefined,
  projectName: string,
  onClose: () => void
) {
  const { remove, removeFromProject } = useSharedActions();
  const proposeOnProtected = useProposeOnProtected(row ? projectId : undefined);
  const [pickedEverywhere, setEverywhere] = useState(false);
  const [typed, setTyped] = useState("");
  const [isWorking, setIsWorking] = useState(false);

  const close = () => {
    setEverywhere(false);
    setTyped("");
    onClose();
  };

  const options =
    row && projectId
      ? sharedDeleteOptions(row, projectId)
      : { removeHere: false, deleteAll: false };
  const everywhere =
    options.deleteAll && (pickedEverywhere || !options.removeHere);
  const ready = !everywhere || typed === row?.key;

  const confirm = async () => {
    if (!row || !projectId || !ready) return;
    setIsWorking(true);
    const remaining = reachWithout(row, projectId);
    try {
      if (everywhere) {
        await remove({ variableId: row.variableId });
        toast.success(
          `${row.key} deleted from ${row.reachedProjects.length} projects.`
        );
      } else {
        await removeFromProject({ variableId: row.variableId, projectId });
        toast.success(`${row.key} removed from ${projectName}.`);
      }
      close();
    } catch (error) {
      const proposed = proposeOnProtected(
        error,
        row,
        everywhere || remaining.length === 0
          ? { kind: "delete" }
          : { kind: "update", reach: remaining }
      );
      if (proposed) close();
      else toast.error(sanitizeConvexError(error));
    }
    setIsWorking(false);
  };

  return {
    options,
    everywhere,
    setEverywhere,
    typed,
    setTyped,
    ready,
    isWorking,
    close,
    confirm,
  };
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
  const state = useSharedDelete(row, projectId, projectName, onClose);
  if (!row || !projectId) return null;

  const count = row.reachedProjects.length;
  const label = state.everywhere
    ? `Delete from all ${count} projects`
    : `Remove from ${projectName}`;

  return (
    <Modal
      isOpen
      onClose={state.close}
      title={`delete ${row.key}?`}
      size="md"
      variant="danger"
      headerClassName="border-danger-line bg-danger-soft text-danger"
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          This value is shared by {count} projects.
        </p>
        <DeleteChoices
          row={row}
          projectId={projectId}
          projectName={projectName}
          removeHere={state.options.removeHere}
          deleteAll={state.options.deleteAll}
          everywhere={state.everywhere}
          onChange={state.setEverywhere}
        />
        {state.everywhere && (
          <KeyConfirmField
            phrase={row.key}
            value={state.typed}
            onChange={state.setTyped}
          />
        )}
        <DialogActions
          onCancel={state.close}
          onConfirm={state.confirm}
          disabled={state.isWorking || !state.ready}
          tone="danger"
        >
          {state.isWorking ? "Working..." : label}
        </DialogActions>
      </div>
    </Modal>
  );
}

/** The delete modal's two radio choices, each shown only when allowed. */
function DeleteChoices({
  row,
  projectId,
  projectName,
  removeHere,
  deleteAll,
  everywhere,
  onChange,
}: {
  row: SharedRow;
  projectId: Id<"projects">;
  projectName: string;
  removeHere: boolean;
  deleteAll: boolean;
  everywhere: boolean;
  onChange: (everywhere: boolean) => void;
}) {
  const name = useId();
  const others = row.reachedProjects
    .filter((project) => project._id !== projectId)
    .map((project) => project.name);
  return (
    <div role="radiogroup" aria-label="Delete from" className="space-y-2">
      {removeHere && (
        <Choice
          name={name}
          checked={!everywhere}
          onSelect={() => onChange(false)}
          title={`Remove from ${projectName} only`}
          detail={
            others.length > 0
              ? `${others.join(", ")} ${others.length === 1 ? "keeps" : "keep"} it.`
              : "No other project uses it, so it moves to trash for 7 days."
          }
        />
      )}
      {deleteAll && (
        <Choice
          name={name}
          checked={everywhere}
          onSelect={() => onChange(true)}
          title={`Delete from all ${row.reachedProjects.length} projects`}
          detail="Moves to trash for 7 days. Type the key to confirm."
        />
      )}
    </div>
  );
}

/** "Type KEY to confirm", as in ConfirmDialog. */
function KeyConfirmField({
  phrase,
  value,
  onChange,
}: {
  phrase: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const fieldId = useId();
  return (
    <div>
      <label htmlFor={fieldId} className="block text-xs text-ink-subtle">
        Type <span className="font-mono text-ink">{phrase}</span> to confirm
      </label>
      <input
        id={fieldId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder={phrase}
        className="mt-1.5 block w-full rounded-lg border px-3 py-2 font-mono text-sm focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong border-line bg-surface-raised text-ink placeholder-ink-faint"
      />
    </div>
  );
}

/**
 * Rejoin the shared value: this project's own value for the key goes to
 * trash (or keeps only environments no shared row covers). Opened from the
 * "Use shared value" row action.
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
  const rows = variable?.overrides ?? [];
  const { revertAllToShared } = useSharedActions();
  const [isWorking, setIsWorking] = useState(false);

  if (!variable || rows.length === 0 || !projectId) return null;

  const others = otherSharingProjects(rows, projectId);
  const ownId = variable._id;
  const outcome = revertOutcome(variable.environments, rows);

  const handleConfirm = async () => {
    setIsWorking(true);
    try {
      // One mutation for every shared row it shadows: all or nothing. A
      // protected environment makes the server file the request itself.
      const result = await revertAllToShared({
        projectId,
        ownVariableId: ownId,
      });
      toast.success(
        "requested" in result
          ? "Sent for approval."
          : `${projectName} uses the shared ${variable.key} again.`
      );
      onClose();
    } catch (error) {
      toast.error(sanitizeConvexError(error));
    }
    setIsWorking(false);
  };

  return (
    <Modal isOpen onClose={onClose} title="use the shared value again?">
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          {projectName} has its own {variable.key}.{" "}
          {others > 0
            ? `The other ${others} ${others === 1 ? "project shares" : "projects share"} ${rows.length === 1 ? "one value" : "it"}.`
            : ""}
        </p>
        <Choice
          name="use-shared-value"
          checked
          onSelect={() => {}}
          title={`Switch ${projectName} to the shared value`}
          detail={
            outcome.kind === "delete"
              ? `${projectName}'s own value goes to trash for 7 days.`
              : `${projectName} keeps its own value only in ${outcome.environments.join(", ")}.`
          }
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
