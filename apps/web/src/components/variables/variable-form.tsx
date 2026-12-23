"use client";

import { useState, type ReactNode } from "react";
import type { Id } from "@convex/_generated/dataModel";
import { ENVIRONMENTS, type Environment } from "@/constants/project";
import { Eye, EyeOff, RotateCcw } from "lucide-react";
import { EnvironmentPicker } from "@/components/environments/environment-picker";
import {
  protectionState,
  resolveEnvironments,
} from "@/components/environments/selection";
import type { Tag } from "@/hooks/useTags";
import { useReachPicker } from "@/hooks/useSharedVariables";
import type { Reach } from "@/lib/shared-variables";
import { TagSelector } from "./tag-selector";
import { SharingSection, type SharingConfig } from "./projects-field";

export type { SharingConfig };

export interface VariableFormData {
  key: string;
  value: string;
  description: string;
  environments: Environment[];
  isSensitive: boolean;
  rotationFrequencyDays?: number;
  tagIds?: string[];
  /** Set when the form shows the Projects row. */
  reach?: Reach;
  /** Projects whose different own value the shared one replaces. */
  replaceTheirs?: Id<"projects">[];
  /** The user changed Projects from what the drawer opened with. */
  reachEdited?: boolean;
  /** Editing a shared row: added projects that keep their own value. */
  keptOwn?: { projectId: Id<"projects">; name: string }[];
}

interface VariableFormProps {
  initialData?: Partial<VariableFormData>;
  onSubmit: (data: VariableFormData) => Promise<void>;
  onCancel: () => void;
  submitLabel?: string;
  isEditing?: boolean;
  showRotation?: boolean;
  availableTags?: Tag[];
  onCreateTag?: (name: string, color: string) => Promise<void>;
  /** Environments this project protects; selecting one turns save into a proposal. */
  protectedEnvironments?: readonly string[];
  /** Environments the caller may write to. Defaults to all of them. */
  allowedEnvironments?: readonly string[];
  /** Renders the Projects row under Environments. */
  sharing?: SharingConfig;
  /** Sits at the start of the actions row, e.g. the All / Only switch. */
  footerStart?: ReactNode;
}

const ROTATION_PRESETS = [
  { label: "30 days", value: 30 },
  { label: "60 days", value: 60 },
  { label: "90 days", value: 90 },
  { label: "180 days", value: 180 },
  { label: "365 days", value: 365 },
];

const defaultFormData: VariableFormData = {
  key: "",
  value: "",
  description: "",
  environments: ["development"],
  isSensitive: false,
};

export function VariableForm({
  initialData,
  onSubmit,
  onCancel,
  submitLabel = "Save",
  isEditing = false,
  showRotation = false,
  availableTags,
  onCreateTag,
  protectedEnvironments,
  allowedEnvironments = ENVIRONMENTS,
  sharing,
  footerStart,
}: VariableFormProps) {
  const [formData, setFormData] = useState<VariableFormData>(() => ({
    ...defaultFormData,
    ...initialData,
  }));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showValue, setShowValue] = useState(!initialData?.isSensitive);
  const [rotationEnabled, setRotationEnabled] = useState(
    () =>
      !!initialData?.rotationFrequencyDays &&
      initialData.rotationFrequencyDays > 0
  );

  const { options, locked, selected } = resolveEnvironments(
    formData.environments,
    allowedEnvironments,
    initialData?.environments
  );
  const { proposing } = protectionState(
    selected,
    initialData?.environments,
    protectedEnvironments
  );

  const picker = useReachPicker(sharing, {
    key: formData.key,
    value: formData.value,
    environments: selected,
  });
  // A new shared value takes no tags or rotation (the shared create has
  // neither). Editing keeps both: an own row being shared moves with its
  // schedule and tags, so they must stay visible and saved.
  const createsShared = !isEditing && picker.shared;
  const pickerTags = offeredTags(availableTags, onCreateTag);
  const label = createsShared
    ? sharedCreateLabel(picker.reach, picker.count)
    : submitLabel;

  const handleKeyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "_")
      .replace(/^[0-9]/, "_");
    setFormData((prev) => ({ ...prev, key: value }));
  };

  // Toggling works off the resolved selection, never off raw state: a scope
  // that narrowed after mount must not resurrect an environment the caller
  // can no longer write to.
  const handleEnvironmentToggle = (env: Environment) => {
    setFormData((prev) => ({
      ...prev,
      environments: selected.includes(env)
        ? selected.filter((e) => e !== env)
        : [...selected, env],
    }));
  };

  const handleRotationToggle = () => {
    if (rotationEnabled) {
      setRotationEnabled(false);
      setFormData((prev) => ({ ...prev, rotationFrequencyDays: 0 }));
    } else {
      setRotationEnabled(true);
      setFormData((prev) => ({
        ...prev,
        rotationFrequencyDays: prev.rotationFrequencyDays || 90,
      }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The clash preview is still running: the submit is disabled and the
    // Projects row says so; an Enter press does nothing and keeps any error.
    if (picker.pending) return;
    setError(null);

    const problem = validationError(
      formData,
      selected,
      isEditing,
      picker.blocked
    );
    if (problem) {
      setError(problem);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        ...formData,
        environments: selected,
        ...picker.formFields,
        ...(createsShared
          ? { tagIds: undefined, rotationFrequencyDays: undefined }
          : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred");
    }
    setIsSubmitting(false);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="rounded-lg p-3 text-sm bg-danger-soft text-danger">
          {error}
        </div>
      )}

      {/* Key field */}
      <div>
        <label
          htmlFor="key"
          className="block text-sm font-medium text-ink-muted"
        >
          Key <span className="text-danger">*</span>
        </label>
        <input
          id="key"
          type="text"
          value={formData.key}
          onChange={handleKeyChange}
          disabled={isEditing}
          placeholder="DATABASE_URL"
          className="mt-1 block w-full rounded-lg border px-4 py-2 font-mono text-base focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong disabled:cursor-not-allowed sm:text-sm border-line bg-surface-raised text-ink placeholder-ink-subtle disabled:bg-surface"
        />
        {isEditing && (
          <p className="mt-1 text-xs text-ink-muted">
            Variable key cannot be changed after creation
          </p>
        )}
      </div>

      <SecretValueField
        value={formData.value}
        isEditing={isEditing}
        showValue={showValue}
        onToggleShow={() => setShowValue((prev) => !prev)}
        onChange={(value) => setFormData((prev) => ({ ...prev, value }))}
      />

      {/* Description field */}
      <div>
        <label
          htmlFor="description"
          className="block text-sm font-medium text-ink-muted"
        >
          Description <span className="text-ink-muted">(optional)</span>
        </label>
        <textarea
          id="description"
          value={formData.description}
          onChange={(e) =>
            setFormData((prev) => ({ ...prev, description: e.target.value }))
          }
          placeholder="Brief description of what this variable is used for..."
          rows={2}
          className="mt-1 block w-full rounded-lg border px-4 py-2 text-base focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong sm:text-sm border-line bg-surface-raised text-ink placeholder-ink-subtle"
        />
      </div>

      <EnvironmentPicker
        allowedEnvironments={options}
        lockedEnvironments={locked}
        selected={selected}
        onToggle={handleEnvironmentToggle}
        protectedEnvironments={protectedEnvironments}
        existingEnvironments={initialData?.environments}
        testIdPrefix="variable"
        warnOnSpan
      />

      {sharing && (
        <SharingSection
          sharing={sharing}
          picker={picker}
          variableKey={formData.key}
        />
      )}

      {createsShared && (
        <SharedCreateNote
          tagsOffered={pickerTags !== null}
          rotationOffered={showRotation}
          data={formData}
        />
      )}

      {!createsShared && pickerTags && (
        <TagSelector
          availableTags={pickerTags}
          selectedTagIds={formData.tagIds ?? []}
          onChange={(tagIds) => setFormData((prev) => ({ ...prev, tagIds }))}
          onCreateTag={onCreateTag}
        />
      )}

      {/* Sensitive toggle */}
      <div>
        <label className="flex items-center gap-3">
          <input
            type="checkbox"
            checked={formData.isSensitive}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                isSensitive: e.target.checked,
              }))
            }
            className="h-4 w-4"
          />
          <span className="text-sm text-ink-muted">
            Mark as sensitive{" "}
            <span className="text-ink-muted">(masks value by default)</span>
          </span>
        </label>
      </div>

      {/* Rotation schedule (shown when the feature is enabled for this org) */}
      {showRotation && !createsShared && (
        <RotationSchedule
          enabled={rotationEnabled}
          frequencyDays={formData.rotationFrequencyDays}
          onToggle={handleRotationToggle}
          onChangeDays={(rotationFrequencyDays) =>
            setFormData((prev) => ({ ...prev, rotationFrequencyDays }))
          }
        />
      )}

      <FormActions
        footerStart={footerStart}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        checking={picker.pending}
        blockedReason={picker.limitBlocked}
        proposing={proposing}
        label={label}
      />
    </form>
  );
}

/**
 * The first reason the form cannot be submitted, or null. A shared save also
 * waits for the clash preview: without it, every other project's different
 * value would be replaced instead of kept.
 */
function validationError(
  data: VariableFormData,
  selected: readonly string[],
  isEditing: boolean,
  sharingBlocked: string | null
): string | null {
  if (!data.key.trim()) return "Key is required";
  if (!data.value.trim() && !isEditing) return "Value is required";
  if (selected.length === 0) return "At least one environment is required";
  return sharingBlocked;
}

/** The submit label for a new shared variable. */
function sharedCreateLabel(reach: Reach, count: number): string {
  if (reach === "all") return "Create in every project";
  return `Create in ${count} ${count === 1 ? "project" : "projects"}`;
}

/**
 * The shared create takes no tags or rotation, so their controls go while
 * the pick is shared. This says so, prominently when the user had already
 * picked some, so nothing is dropped unseen.
 */
function SharedCreateNote({
  tagsOffered,
  rotationOffered,
  data,
}: {
  /** Whether this form shows the tag picker. */
  tagsOffered: boolean;
  /** The org's secret_rotation gate: only then can a schedule be set later. */
  rotationOffered: boolean;
  data: Pick<VariableFormData, "tagIds" | "rotationFrequencyDays">;
}) {
  if (!tagsOffered && !rotationOffered) return null;
  const picked =
    (data.tagIds?.length ?? 0) > 0 || (data.rotationFrequencyDays ?? 0) > 0;
  const later = rotationOffered
    ? " Set a schedule afterwards from its edit drawer."
    : "";
  return (
    <p
      className={
        picked
          ? "rounded-lg px-3 py-2.5 text-[13px] bg-warning-soft text-warning"
          : "text-xs text-ink-subtle"
      }
    >
      {picked
        ? `The tags and rotation schedule you picked are not saved with a shared variable.${later}`
        : `A shared variable is created without tags or a rotation schedule.${later}`}
    </p>
  );
}

/** Cancel and submit, with an optional control at the start of the row. */
function FormActions({
  footerStart,
  onCancel,
  isSubmitting,
  checking,
  blockedReason,
  proposing,
  label,
}: {
  footerStart?: ReactNode;
  onCancel: () => void;
  isSubmitting: boolean;
  /** The shared clash preview is still running. */
  checking: boolean;
  /** Why the submit is disabled outright, e.g. the shared variable cap. */
  blockedReason: string | null;
  proposing: boolean;
  label: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-3 pt-4 ${footerStart ? "justify-between" : "justify-end"}`}
    >
      {footerStart}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSubmitting}
          className="rounded-lg px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 text-ink-muted hover:bg-surface-hover"
        >
          Cancel
        </button>
        <button
          type="submit"
          data-testid="variable-submit"
          disabled={isSubmitting || checking || blockedReason !== null}
          title={blockedReason ?? undefined}
          className="rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 bg-ink text-ink-inverse hover:bg-ink-muted"
        >
          {isSubmitting
            ? "Saving..."
            : checking
              ? "Checking projects..."
              : proposing
                ? "Propose change"
                : label}
        </button>
      </div>
    </div>
  );
}

/**
 * The value input and its reveal toggle. Its own component so the form body
 * stays about the variable rather than about masking one field.
 */
function SecretValueField({
  value,
  isEditing,
  showValue,
  onToggleShow,
  onChange,
}: {
  value: string;
  isEditing: boolean;
  showValue: boolean;
  onToggleShow: () => void;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label
        htmlFor="value"
        className="block text-sm font-medium text-ink-muted"
      >
        Value{" "}
        {isEditing ? (
          <span className="text-ink-muted">(leave empty to keep current)</span>
        ) : (
          <span className="text-danger">*</span>
        )}
      </label>
      <div className="relative mt-1">
        <input
          id="value"
          type={showValue ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={
            isEditing ? "Enter new value or leave empty" : "postgres://..."
          }
          className="block w-full rounded-lg border px-4 py-2 pr-10 font-mono text-base focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong sm:text-sm border-line bg-surface-raised text-ink placeholder-ink-subtle"
        />
        <button
          type="button"
          onClick={onToggleShow}
          aria-label={showValue ? "Hide value" : "Show value"}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted hover:text-ink-muted"
        >
          {showValue ? (
            <EyeOff className="h-5 w-5" />
          ) : (
            <Eye className="h-5 w-5" />
          )}
        </button>
      </div>
    </div>
  );
}

/** The rotation reminder schedule, shown when the org has the feature. */
function RotationSchedule({
  enabled,
  frequencyDays,
  onToggle,
  onChangeDays,
}: {
  enabled: boolean;
  frequencyDays?: number;
  onToggle: () => void;
  onChangeDays: (days: number) => void;
}) {
  return (
    <div className="rounded-lg border p-4 border-line">
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={enabled}
          onChange={onToggle}
          className="h-4 w-4"
        />
        <span className="flex items-center gap-2 text-sm text-ink-muted">
          <RotateCcw className="h-4 w-4 text-ink-muted" />
          Enable rotation schedule
        </span>
      </label>
      {enabled && (
        <div className="mt-3 ml-7">
          <select
            value={frequencyDays || 90}
            onChange={(e) => onChangeDays(Number(e.target.value))}
            aria-label="Rotation frequency"
            className="rounded-lg border px-3 py-1.5 text-base focus:border-line-strong focus:outline-none focus:ring-1 focus:ring-line-strong sm:text-sm border-line bg-surface-raised text-ink"
          >
            {ROTATION_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                Every {preset.label}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-xs text-ink-subtle">
            You&apos;ll receive reminders before the secret expires.
          </p>
        </div>
      )}
    </div>
  );
}

/** The tags the picker shows, or null when it is not offered at all. */
function offeredTags(
  availableTags: Tag[] | undefined,
  onCreateTag: unknown
): Tag[] | null {
  if (availableTags === undefined) return null;
  return availableTags.length > 0 || onCreateTag !== undefined
    ? availableTags
    : null;
}
