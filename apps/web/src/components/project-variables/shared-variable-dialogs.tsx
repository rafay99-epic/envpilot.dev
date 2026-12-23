"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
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
  shadowedRows,
  canEditOnlyHere,
  hasOwnValue,
  hasSplitOwnValues,
  reachesOnlyOne,
  expectedVersionFor,
  expectOwnAbsentFor,
  nextOpenedVersions,
  ownValueEnvironments,
  reachWithout,
  rotationChange,
  revertOutcome,
  sameMembers,
  sharedDeleteOptions,
  toReachArg,
  type OpenedVersions,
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
  everyProject = false,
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
  /** Opened outside any project: edits are for all of them, with no switch. */
  everyProject?: boolean;
}) {
  const { row, markSaved, expectedVersion, expectOwnAbsent } = useLiveSharedRow(
    variable?.shared ?? null,
    projectId,
    projectName,
    onClose
  );
  const { update } = useSharedActions();
  const protection = useProtection(row ? projectId : undefined);
  const picker = useSharedPicker(row ? organizationId : undefined);
  const [pickedScope, setScope] = useEditScope(row);
  const scope = everyProject ? "all" : pickedScope;
  const filled = useFilledRow(row);

  const handleSave = async (
    _variableId: Id<"environmentVariables">,
    data: VariableFormData
  ) => {
    if (!row || !projectId) return;
    const opened = filled ?? row;
    const rotation = showRotation
      ? rotationChange(opened.rotationFrequencyDays, data.rotationFrequencyDays)
      : undefined;
    const fieldsChanged =
      rotation !== undefined || editsSharedFields(opened, data);
    const reach = data.reach ?? row.reach;
    // Compared with what the drawer opened with, not the live row: a
    // projects change someone else made meanwhile is never written back.
    const reachChanged = scope === "all" && data.reachEdited === true;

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
    if (!fieldsChanged && !reachChanged) {
      toast("No changes to save.");
      return;
    }

    // One write for the fields and the projects together, or one change
    // request when any project it reaches protects a touched environment.
    // Before the write: the row leaving the list because of this save is
    // not someone else's change.
    markSaved(true);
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
        // The form shows the shared row's fields. "Only this project" sends
        // only the ones the user changed, so a project's own description and
        // sensitive flag survive a value-only edit.
        description:
          scope === "all" || data.description !== (opened.description ?? "")
            ? data.description
            : undefined,
        isSensitive:
          scope === "all" || data.isSensitive !== opened.isSensitive
            ? data.isSensitive
            : undefined,
        rotationFrequencyDays: rotation,
        reach: reachChanged ? toReachArg(reach) : undefined,
        expectedVersion: expectedVersion(scope),
        expectOwnAbsent: expectOwnAbsent(scope),
        scope,
      });
      toast.success(
        "requested" in result
          ? "Sent for approval."
          : saveSummary(scope, projectName, data.keptOwn ?? [])
      );
    } catch (error) {
      markSaved(false);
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
              hint:
                scope === "this"
                  ? "Projects apply to the shared value. Switch to all projects to change them."
                  : "Turn a project off to stop sharing with it. Turn one on to add it.",
              // Added projects with their own value keep it; the drawer
              // says so before the save instead of counting them in.
              checkClashes: { keepOnly: true },
            }
          : undefined
      }
      footerStart={
        row &&
        !everyProject &&
        (!reachesOnlyOne(row) || scope === "this") && (
          <ScopeSwitch
            row={row}
            projectName={projectName}
            scope={scope}
            onChange={setScope}
            canEditHere={canEditOnlyHere(row, variable?.ownOverlaps, {
              canCreate: canCreateVariable,
              canUpdate: canUpdateVariable,
            })}
          />
        )
      }
    />
  );
}

/**
 * The shared row a drawer edits, read live. The list hands over the row as
 * it was when clicked; reading it from forProject means a change someone
 * else makes while the drawer is open is seen (the Projects row refuses to
 * overwrite a reach that moved underneath). When the row leaves this
 * project's list for a reason other than this drawer's own save (unshared
 * here, deleted, access changed), the drawer closes with a toast instead of
 * showing a stale variable.
 */
function useLiveSharedRow(
  snapshot: SharedRow | null,
  projectId: Id<"projects"> | undefined,
  projectName: string,
  onClose: () => void
): {
  row: SharedRow | null;
  /** True before this drawer's write, false if that write failed. */
  markSaved: (writing: boolean) => void;
  expectedVersion: (scope: "all" | "this") => number | undefined;
  expectOwnAbsent: (scope: "all" | "this") => boolean | undefined;
} {
  const data = useSharedForProject(snapshot ? projectId : undefined);
  const live = data?.rows.find(
    (candidate) => candidate.variableId === snapshot?.variableId
  );
  const row = snapshot ? (live ?? snapshot) : null;
  // The versions the form was filled from, captured when a row opens and
  // dropped when the drawer closes: the save sends the matching one so the
  // server refuses it if someone else changed the row meanwhile.
  // Read from the live row only: the list's click-time copy may be older.
  const [opened, setOpened] = useState<OpenedVersions | null>(null);
  const nextOpened = nextOpenedVersions(opened, live ?? null);
  if (nextOpened !== opened) setOpened(nextOpened);
  // Set while this drawer's own write is in flight or done, so the row
  // leaving the list because of it is not reported as someone else's change.
  // It never outlives the save: a successful save closes the drawer
  // (VariableEditModal calls onClose after onSave), which clears it below.
  const [savedId, setSavedId] = useState<string | null>(null);
  if (!row && savedId !== null) setSavedId(null);
  const goneKey =
    snapshot !== null &&
    data !== undefined &&
    live === undefined &&
    savedId !== snapshot.variableId
      ? snapshot.key
      : null;
  useEffect(() => {
    if (goneKey === null) return;
    toast(`${goneKey} is no longer shared with ${projectName}.`);
    onClose();
  }, [goneKey, projectName, onClose]);
  return {
    row,
    markSaved: (writing) =>
      setSavedId(writing ? (snapshot?.variableId ?? null) : null),
    expectedVersion: (scope) =>
      expectedVersionFor(
        nextOpened?.id === row?.variableId ? nextOpened : null,
        scope
      ),
    expectOwnAbsent: (scope) =>
      expectOwnAbsentFor(
        nextOpened?.id === row?.variableId ? nextOpened : null,
        scope
      ),
  };
}

/**
 * The row as the edit form was filled from it (the form fills once per
 * row): edits are compared with this, so a field someone else changed
 * meanwhile never counts as the user's change.
 */
function useFilledRow(row: SharedRow | null): SharedRow | null {
  const [filled, setFilled] = useState<SharedRow | null>(null);
  if ((row?.variableId ?? null) !== (filled?.variableId ?? null)) {
    setFilled(row);
  }
  return filled;
}

/**
 * Which projects an edit of this row changes. The pick lasts while the
 * drawer is open, even if the row meanwhile shrinks to this project alone;
 * every opening starts from the default: every project when the caller may
 * edit them all, else only this one (the list offers Edit only when one of
 * the two is allowed). With "all", a row that reaches only this project has
 * no other projects, so the switch is hidden.
 */
function useEditScope(
  row: SharedRow | null
): ["all" | "this", (scope: "all" | "this") => void] {
  const [picked, setPicked] = useState<{
    id: string;
    scope: "all" | "this";
  } | null>(null);
  if (!row && picked !== null) setPicked(null);
  const scope = !row
    ? "all"
    : picked?.id === row.variableId
      ? picked.scope
      : row.canEdit
        ? "all"
        : "this";
  const choose = (next: "all" | "this") => {
    if (row) setPicked({ id: row.variableId, scope: next });
  };
  return [scope, choose];
}

/** Whether the drawer changes the value or a field of the shared row. */
function editsSharedFields(row: SharedRow, data: VariableFormData): boolean {
  return (
    data.value !== "" ||
    data.description !== (row.description ?? "") ||
    data.isSensitive !== row.isSensitive ||
    !sameMembers(data.environments, row.environments)
  );
}

/** The footer's All N projects / Only <project> switch. */
function ScopeSwitch({
  row,
  projectName,
  scope,
  onChange,
  canEditHere,
}: {
  row: SharedRow;
  projectName: string;
  scope: "all" | "this";
  onChange: (scope: "all" | "this") => void;
  canEditHere: boolean;
}) {
  return (
    <Segmented
      label="Which projects this edit changes"
      value={scope}
      onChange={onChange}
      options={[
        {
          value: "all",
          // "all" also covers projects created later, so no count.
          label:
            row.reach === "all"
              ? "All projects"
              : `All ${row.reachedProjects.length} projects`,
          disabled: !row.canEdit,
          testId: "shared-scope-all",
        },
        {
          value: "this",
          label: `Only ${projectName}`,
          disabled: !canEditHere,
          testId: "shared-scope-this",
        },
      ]}
    />
  );
}

/**
 * The success toast for a shared edit. Added projects the clash preview
 * found keeping their own value are named; nothing is counted.
 */
function saveSummary(
  scope: "all" | "this",
  projectName: string,
  keptOwn: readonly { name: string }[]
): string {
  if (scope === "this") return `${projectName} now has its own value.`;
  // No project count: projects whose own value the caller cannot read are
  // kept too, and the client cannot see them, so any number could be wrong.
  const kept =
    keptOwn.length === 0
      ? ""
      : ` ${listNames(keptOwn.map((project) => project.name))} ${keptOwn.length === 1 ? "keeps its" : "keep their"} own value.`;
  return `Shared value updated.${kept}`;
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
  if (hasSplitOwnValues(row, ownOverlaps)) {
    const count =
      ownOverlaps.length > 1 ? String(ownOverlaps.length) : "several";
    return `${projectName} already has ${count} own values for ${row.key} in these environments. Edit those rows directly.`;
  }
  if (data.value === "" && !row.canReveal && !hasOwnValue(row, ownOverlaps)) {
    return `Enter a value to give ${projectName} its own.`;
  }
  // The own row is not on the loaded list, so its environments are unknown
  // here; changing them could drop some. Its other fields still save.
  if (
    row.overriddenHere &&
    ownOverlaps.length === 0 &&
    !sameMembers(data.environments, row.environments)
  ) {
    return `${projectName}'s own ${row.key} is further down the list. Load more variables to change its environments, or edit that row directly.`;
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
  onClose: () => void,
  /** Called before the write, so its own effect is not reported as gone. */
  beforeWrite: (writing: boolean) => void,
  everyProject: boolean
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
      ? everyProject
        ? { removeHere: false, deleteAll: row.canDelete }
        : sharedDeleteOptions(row, projectId)
      : { removeHere: false, deleteAll: false };
  const everywhere =
    options.deleteAll && (pickedEverywhere || !options.removeHere);
  // No choice the caller may take means nothing to confirm (the list never
  // opens the modal then, but a rights change while it is open can).
  const allowed = options.removeHere || options.deleteAll;
  const ready = allowed && (!everywhere || typed === row?.key);

  const confirm = async () => {
    if (!row || !projectId || !ready) return;
    setIsWorking(true);
    const remaining = reachWithout(row, projectId);
    beforeWrite(true);
    try {
      if (everywhere) {
        await remove({ variableId: row.variableId });
        toast.success(`${row.key} deleted.`);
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
      beforeWrite(false);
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
  everyProject = false,
}: {
  variable: Variable | null;
  onClose: () => void;
  projectId: Id<"projects"> | undefined;
  projectName: string;
  /** Opened outside any project: only deleting it everywhere is offered. */
  everyProject?: boolean;
}) {
  // Read live, like the edit drawer: the choices, counts and any proposal
  // come from the row's current reach, not the list's click-time snapshot.
  const { row, markSaved } = useLiveSharedRow(
    variable?.shared ?? null,
    projectId,
    projectName,
    onClose
  );
  const state = useSharedDelete(
    row,
    projectId,
    projectName,
    onClose,
    markSaved,
    everyProject
  );
  if (!row || !projectId) return null;

  const count = row.reachedProjects.length;
  const label = state.everywhere
    ? deleteAllLabel(row)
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
          {row.reach === "all"
            ? "This value is shared by every project, including ones created later. Deleting it everywhere also stops new projects getting it."
            : reachesOnlyOne(row)
              ? `Only ${projectName} uses this shared value.`
              : `This value is shared by ${count} projects.`}
        </p>
        {state.options.removeHere || state.options.deleteAll ? (
          <DeleteChoices
            row={row}
            projectId={projectId}
            projectName={projectName}
            removeHere={state.options.removeHere}
            deleteAll={state.options.deleteAll}
            everywhere={state.everywhere}
            onChange={state.setEverywhere}
          />
        ) : (
          <p className="text-sm text-warning">
            You no longer have permission to remove or delete {row.key}.
          </p>
        )}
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
          testId="shared-delete-confirm"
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
          testId="shared-remove-here"
          title={`Remove from ${projectName} only`}
          // Offered only when another project keeps it (sharedDeleteOptions).
          detail={`${others.join(", ")} ${others.length === 1 ? "keeps" : "keep"} it.`}
        />
      )}
      {deleteAll && (
        <Choice
          name={name}
          checked={everywhere}
          onSelect={() => onChange(true)}
          testId="shared-delete-all"
          title={
            reachesOnlyOne(row) ? `Delete ${row.key}` : deleteAllLabel(row)
          }
          detail="Moves to trash for 7 days. Type the key to confirm."
        />
      )}
    </div>
  );
}

/** The delete-everywhere wording; an all-projects row also covers new ones. */
function deleteAllLabel(row: SharedRow): string {
  if (reachesOnlyOne(row)) return "Delete";
  return row.reach === "all"
    ? "Delete from every project"
    : `Delete from all ${row.reachedProjects.length} projects`;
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
  // Live only, so the preview matches what the revert will do now.
  const live = useSharedForProject(variable ? projectId : undefined)?.rows;
  const rows = variable && live ? shadowedRows(variable, live) : [];
  const { revertAllToShared } = useSharedActions();
  const [isWorking, setIsWorking] = useState(false);
  // Nothing left to rejoin (someone reverted it, or the shared row left this
  // project): say so and close, instead of vanishing mid-read.
  const goneKey =
    variable && live !== undefined && rows.length === 0 ? variable.key : null;
  useEffect(() => {
    if (goneKey === null) return;
    toast(`${goneKey} no longer has a shared value in ${projectName}.`);
    onClose();
  }, [goneKey, projectName, onClose]);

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
          : result.kept.length > 0
            ? `${projectName} uses the shared ${variable.key} again, and keeps its own value in ${result.kept.join(", ")}.`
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
          testId="shared-revert-confirm"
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
  testId,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  detail: string;
  testId?: string;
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
        data-testid={testId}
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
  testId,
  children,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  disabled: boolean;
  tone: keyof typeof TONE;
  /** Stable handle for the e2e suite; labels change with the row. */
  testId?: string;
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
        data-testid={testId}
        className={`rounded-lg border bg-transparent px-3.5 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${TONE[tone]}`}
      >
        {children}
      </button>
    </div>
  );
}
