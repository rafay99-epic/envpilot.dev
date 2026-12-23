"use client";

import { useId, type KeyboardEvent, type ReactNode } from "react";
import type { Id } from "@convex/_generated/dataModel";
import type { Clash, PickerProject } from "@/hooks";
import type { ReachPicker } from "@/hooks/useSharedVariables";
import {
  hiddenReachCount,
  listNames,
  toggleReach,
  type Reach,
} from "@/lib/shared-variables";

/**
 * The Projects row of the variable drawers. Same toggles as Environments,
 * neutral when on. One project is a normal variable; more (or All projects)
 * share one value.
 */
export function ProjectsField({
  projects,
  hint,
  ...toggles
}: Omit<ProjectTogglesProps, "projects" | "labelId"> & {
  /** Undefined while the picker query loads. */
  projects: readonly PickerProject[] | undefined;
  hint: ReactNode;
}) {
  const labelId = useId();
  return (
    <div>
      <span id={labelId} className="block text-sm font-medium text-ink-muted">
        Projects
      </span>
      {projects === undefined ? (
        // The reach already holds its projects; only the toggles wait.
        <p role="status" className="mt-2 text-sm text-ink-subtle">
          Loading projects...
        </p>
      ) : (
        <ProjectToggles labelId={labelId} projects={projects} {...toggles} />
      )}
      <p className="mt-1.5 text-xs text-ink-subtle">{hint}</p>
    </div>
  );
}

interface ProjectTogglesProps {
  labelId: string;
  projects: readonly PickerProject[];
  currentProjectId: Id<"projects">;
  reach: Reach;
  onChange: (reach: Reach) => void;
  /** Whether the caller holds the right this drawer's write needs there. */
  canUse: (project: PickerProject) => boolean;
  /** The current project cannot be switched off. */
  lockCurrent: boolean;
  disabled?: boolean;
}

function ProjectToggles({
  labelId,
  projects,
  currentProjectId,
  reach,
  onChange,
  canUse,
  lockCurrent,
  disabled = false,
}: ProjectTogglesProps) {
  const allIds = projects.map((project) => project._id);
  const isAll = reach === "all";
  const picked = new Set(isAll ? allIds : reach);
  const canPickAll = projects.length > 0 && projects.every(canUse);
  // A reach can name projects the caller cannot see. They stay in it
  // (toggling only touches the clicked project); the count says so.
  const hidden = hiddenReachCount(reach, allIds);
  // Hidden projects are not counted: the last project the caller can act on
  // stays on, so the reach never ends up only in projects they cannot see.
  const usableOn = isAll
    ? 0
    : projects.filter((project) => canUse(project) && picked.has(project._id))
        .length;

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="mt-2 flex flex-wrap gap-2"
    >
      {projects.map((project) => {
        const isCurrent = project._id === currentProjectId;
        const on = picked.has(project._id);
        const locked =
          disabled ||
          !canUse(project) ||
          (lockCurrent && isCurrent) ||
          // Never empty: the last project on stays on.
          (on && !isAll && usableOn <= 1);
        return (
          <button
            key={project._id}
            type="button"
            aria-pressed={on}
            disabled={locked}
            title={
              canUse(project)
                ? undefined
                : "You cannot change variables in this project."
            }
            // Leaving "all" expands only to projects this drawer may act on.
            onClick={() =>
              onChange(
                toggleReach(
                  reach,
                  project._id,
                  pickable(projects, canUse, currentProjectId)
                )
              )
            }
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed ${projectToggleClasses(on)} ${canUse(project) ? "" : "opacity-50"}`}
          >
            {project.name}
            {isCurrent && (
              <span className="font-normal text-ink-subtle"> (this)</span>
            )}
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={isAll}
        disabled={disabled || !canPickAll}
        title={
          canPickAll
            ? "Every project, including ones created later"
            : "You cannot change variables in every project."
        }
        // Off expands to every project listed here that the caller can
        // pick, so they can then switch some off.
        onClick={() =>
          onChange(isAll ? pickable(projects, canUse, currentProjectId) : "all")
        }
        className={`rounded-lg border border-dashed border-line-strong px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${isAll ? "bg-surface-hover text-ink" : "bg-transparent text-ink-muted hover:bg-surface-hover"}`}
      >
        All projects
      </button>
      {hidden > 0 && (
        <span className="self-center text-xs text-ink-subtle">
          +{hidden} {hidden === 1 ? "project" : "projects"} you cannot see
        </span>
      )}
    </div>
  );
}

/** Every listed project the caller can pick, always including this one. */
function pickable(
  projects: readonly PickerProject[],
  canUse: (project: PickerProject) => boolean,
  currentProjectId: Id<"projects">
): Id<"projects">[] {
  const ids = projects.filter(canUse).map((project) => project._id);
  return ids.includes(currentProjectId) ? ids : [currentProjectId, ...ids];
}

function projectToggleClasses(on: boolean): string {
  return on
    ? "ring-1 ring-line-strong bg-surface-hover text-ink"
    : "bg-surface-raised text-ink-muted hover:bg-surface-hover";
}

/**
 * Two-option switch styled like the drawer's Single / Bulk Paste tabs, for
 * choices that sit inline (a clash note, the edit footer).
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<{
    value: T;
    label: string;
    disabled?: boolean;
    /** Stable handle for the e2e suite; labels change with the data. */
    testId?: string;
  }>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const enabled = options.filter((option) => !option.disabled);
  // Radio semantics: one Tab stop (the checked option, else the first
  // enabled one) and the arrow keys move and select.
  const tabStop = enabled.some((option) => option.value === value)
    ? value
    : enabled[0]?.value;
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0 || enabled.length === 0) return;
    event.preventDefault();
    const at = enabled.findIndex((option) => option.value === value);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    onChange(next.value);
    event.currentTarget
      .querySelector<HTMLButtonElement>(
        `[data-value="${CSS.escape(next.value)}"]`
      )
      ?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className="inline-flex shrink-0 gap-1 rounded-lg p-1 bg-surface-raised"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          tabIndex={option.value === tabStop ? 0 : -1}
          disabled={option.disabled}
          data-value={option.value}
          data-testid={option.testId}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            value === option.value
              ? "shadow-sm bg-surface-hover text-ink"
              : "text-ink-faint hover:text-ink"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * One note per project that already has this key with a different value,
 * each with a Keep theirs / Use this one switch, then one muted line for the
 * projects whose copy matches and is simply merged.
 */
export function ClashNotes({
  variableKey,
  clashes,
  replaced,
  onReplace,
}: {
  variableKey: string;
  clashes: readonly Clash[];
  /** Projects whose own value the new shared one replaces. */
  replaced: ReadonlySet<Id<"projects">>;
  onReplace: (projectId: Id<"projects">, replace: boolean) => void;
}) {
  const different = clashes.filter((clash) => clash.verdict === "different");
  const same = clashes.filter((clash) => clash.verdict === "same");
  if (clashes.length === 0) return null;

  return (
    <div className="space-y-2" data-testid="shared-clashes">
      {different.map((clash) => (
        <div
          key={clash.projectId}
          className="rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning"
        >
          {clash.name} already has {variableKey} with a different value.
          <div className="mt-1.5 flex items-center justify-between gap-2.5 text-ink-muted">
            <span>Keep {clash.name}&apos;s own value?</span>
            <Segmented
              label={`${clash.name}'s value`}
              value={
                clash.canReplace && replaced.has(clash.projectId)
                  ? "replace"
                  : "keep"
              }
              onChange={(choice) =>
                onReplace(clash.projectId, choice === "replace")
              }
              options={[
                { value: "keep", label: "Keep theirs" },
                {
                  value: "replace",
                  label: "Use this one",
                  disabled: !clash.canReplace,
                },
              ]}
            />
          </div>
          {!clash.canReplace && (
            <p className="mt-1 text-xs text-ink-subtle">
              You cannot replace {clash.name}&apos;s value here.
            </p>
          )}
        </div>
      ))}
      {same.length > 0 && (
        <p className="text-xs text-ink-subtle">
          {listNames(same.map((clash) => clash.name))}{" "}
          {same.length === 1
            ? "has the same value already, so its copy is simply merged."
            : "have the same value already, so their copies are simply merged."}
        </p>
      )}
    </div>
  );
}

/** What the drawers pass to show the Projects row. */
export interface SharingConfig {
  /** Undefined while the picker query loads. */
  projects: readonly PickerProject[] | undefined;
  currentProjectId: Id<"projects">;
  initialReach: Reach;
  /** Which right a project toggle needs: create (Add) or update (Edit). */
  right: "canCreate" | "canWrite";
  /** The current project cannot be switched off. */
  lockCurrent: boolean;
  /** Greys the row out, e.g. while editing only this project's value. */
  disabled?: boolean;
  hint: ReactNode;
  /** Check other projects' own values when the reach grows (create, share). */
  checkClashes?: {
    variableId?: Id<"environmentVariables">;
    /**
     * Editing a shared row: only report projects added since the drawer
     * opened.
     */
    keepOnly?: true;
  };
  /** Shown under the row while the reach is shared, e.g. the tier cap. */
  notice?: ReactNode;
  /** Set when a shared pick cannot be saved (the tier cap): the reason. */
  sharedBlocked?: string;
  /** The tier cap is not known yet: a shared pick waits, neutrally. */
  sharedPending?: boolean;
}

/** The Projects row with its notice and clash notes, driven by the form. */
export function SharingSection({
  sharing,
  picker,
  variableKey,
}: {
  sharing: SharingConfig;
  picker: ReachPicker;
  variableKey: string;
}) {
  return (
    <>
      <ProjectsField
        projects={sharing.projects}
        currentProjectId={sharing.currentProjectId}
        reach={picker.reach}
        onChange={picker.setReach}
        canUse={(project) => project[sharing.right]}
        lockCurrent={sharing.lockCurrent}
        disabled={sharing.disabled}
        hint={sharing.hint}
      />
      {picker.conflict && (
        <p
          role="alert"
          className="rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning"
        >
          {picker.blocked}
        </p>
      )}
      {picker.pending && (
        <p role="status" className="text-xs text-ink-subtle">
          Checking the other projects...
        </p>
      )}
      {picker.shared && sharing.notice}
      {picker.shared &&
        !sharing.disabled &&
        (sharing.checkClashes?.keepOnly ? (
          <KeptOwnNotes variableKey={variableKey} clashes={picker.clashes} />
        ) : (
          <ClashNotes
            variableKey={variableKey}
            clashes={picker.clashes}
            replaced={picker.replaced}
            onReplace={picker.setReplace}
          />
        ))}
    </>
  );
}

/**
 * Projects added to an existing shared variable that already hold their own
 * value for it. The edit cannot replace them, so they keep it; saying so
 * here is what keeps the save from looking like it reached them.
 */
function KeptOwnNotes({
  variableKey,
  clashes,
}: {
  variableKey: string;
  clashes: readonly Clash[];
}) {
  if (clashes.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="shared-kept-own">
      {clashes.map((clash) => (
        <p
          key={clash.projectId}
          className="rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning"
        >
          {clash.name} already has its own {variableKey}, so {clash.name} keeps
          its own value.
        </p>
      ))}
    </div>
  );
}
