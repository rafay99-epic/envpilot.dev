"use client";

import { useState } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { TerminalBadge } from "@/components/dashboard/terminal-ui";
import { TagBadge } from "@/components/variables";
import { formatDateWith } from "@/lib/format";
import { createLogger } from "@/lib/logger";
import { revealKey, type OrgVariable } from "@/lib/org-variables";
import { useTimeZone } from "@/hooks/useTimeZone";
import { UsedIn } from "./used-in";

const log = createLogger("app/dashboard/variables");

const UPDATED_AT_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "numeric",
  day: "numeric",
  year: "numeric",
};

export interface OrgVariableRights {
  canEdit: boolean;
  canDelete: boolean;
}

const COLUMNS = ["Key", "Used in", "Environments", "Updated"];

export function OrgVariablesTable({
  variables,
  ownValueIn,
  tagsById,
  revealedValues,
  revealingIds,
  rightsFor,
  onReveal,
  onEdit,
  onDelete,
}: {
  variables: readonly OrgVariable[];
  ownValueIn: ReadonlyMap<string, readonly string[]>;
  tagsById: ReadonlyMap<string, { _id: string; name: string; color: string }>;
  /** By `revealKey`, so a value goes away when its variable changes. */
  revealedValues: Readonly<Record<string, string>>;
  revealingIds: ReadonlySet<string>;
  rightsFor: (variable: OrgVariable) => OrgVariableRights;
  onReveal: (variable: OrgVariable) => void;
  onEdit: (variable: OrgVariable) => void;
  onDelete: (variable: OrgVariable) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-line">
            {COLUMNS.map((column) => (
              <th
                key={column}
                className="px-5 py-3 text-left text-xs font-medium tracking-wider text-accent/70 uppercase"
              >
                {column}
              </th>
            ))}
            <th className="px-5 py-3 text-right text-xs font-medium tracking-wider text-accent/70 uppercase">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {variables.map((variable) => {
            const rights = rightsFor(variable);
            return (
              <VariableRow
                key={variable._id}
                variable={variable}
                ownValueIn={ownValueIn.get(variable._id) ?? []}
                revealedValue={revealedValues[revealKey(variable)] ?? null}
                isRevealing={revealingIds.has(variable._id)}
                onReveal={() => onReveal(variable)}
                onEdit={rights.canEdit ? () => onEdit(variable) : undefined}
                onDelete={
                  rights.canDelete ? () => onDelete(variable) : undefined
                }
                tags={variable.tagIds?.flatMap((id) => tagsById.get(id) ?? [])}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function VariableRow({
  variable,
  ownValueIn,
  revealedValue,
  isRevealing,
  onReveal,
  onEdit,
  onDelete,
  tags,
}: {
  variable: OrgVariable;
  ownValueIn: readonly string[];
  revealedValue: string | null;
  isRevealing: boolean;
  onReveal: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  tags?: Array<{ _id: string; name: string; color: string }>;
}) {
  const [isValueVisible, setIsValueVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  // An empty value is a value: only null means not revealed yet.
  const isShown = isValueVisible && revealedValue !== null;
  const timeZone = useTimeZone();

  const handleToggleReveal = () => {
    if (revealedValue === null && !isRevealing) {
      onReveal();
      setIsValueVisible(true);
    } else {
      setIsValueVisible(!isValueVisible);
    }
  };

  const handleCopy = async () => {
    if (revealedValue === null) return;
    try {
      await navigator.clipboard.writeText(`${variable.key}=${revealedValue}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      log.warn("variable_copy_failed", {
        variableId: variable._id,
        reason: error instanceof Error ? error.message : "clipboard_failed",
      });
    }
  };

  return (
    <tr
      data-testid="org-variable-row"
      className="transition-colors hover:bg-accent-soft"
    >
      <td className="whitespace-nowrap px-5 py-3">
        <div className="flex items-center gap-2">
          {variable.isSensitive && (
            <Lock className="h-3.5 w-3.5 text-warning" />
          )}
          <code className="font-mono text-sm text-warning">{variable.key}</code>
        </div>
        {variable.description && (
          <p className="mt-0.5 text-xs text-ink-faint">
            {variable.description}
          </p>
        )}
        {isShown && (
          <div className="mt-1 rounded bg-surface-raised px-2 py-1">
            <code className="break-all font-mono text-xs text-accent">
              {revealedValue || "(empty)"}
            </code>
          </div>
        )}
      </td>
      <td className="px-5 py-3 whitespace-nowrap">
        <UsedIn variable={variable} ownValueIn={ownValueIn} />
      </td>
      <td className="whitespace-nowrap px-5 py-3">
        <EnvironmentBadges variable={variable} tags={tags} />
      </td>
      <td className="whitespace-nowrap px-5 py-3 text-sm text-ink-subtle">
        {formatDateWith(variable.updatedAt, UPDATED_AT_OPTIONS, timeZone)}
      </td>
      <td className="whitespace-nowrap px-5 py-3 text-right">
        <div className="flex items-center justify-end gap-1">
          <button
            onClick={handleToggleReveal}
            disabled={isRevealing}
            className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-accent disabled:opacity-50"
            aria-label={isShown ? "Hide value" : "Reveal value"}
            title={isShown ? "Hide value" : "Reveal value"}
          >
            {isRevealing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isShown ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
          <button
            onClick={handleCopy}
            disabled={revealedValue === null}
            className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-accent disabled:opacity-30"
            aria-label="Copy key=value"
            title={copied ? "Copied!" : "Copy key=value"}
          >
            {copied ? (
              <Check className="h-4 w-4 text-accent" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>
          {onEdit && (
            <button
              onClick={onEdit}
              className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-accent"
              aria-label={`Edit ${variable.key}`}
              title="Edit variable"
            >
              <Pencil className="h-4 w-4" />
            </button>
          )}
          {onDelete && (
            <button
              onClick={onDelete}
              className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-danger"
              aria-label={`Delete ${variable.key}`}
              title="Delete variable"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

/** Its environments, rotation state and tags. */
function EnvironmentBadges({
  variable,
  tags,
}: {
  variable: OrgVariable;
  tags?: Array<{ _id: string; name: string; color: string }>;
}) {
  const { rotationStatus: rotation } = variable;
  return (
    <div className="flex flex-wrap gap-1">
      {variable.environments.map((env) => (
        <TerminalBadge key={env} color="green">
          {env}
        </TerminalBadge>
      ))}
      {rotation === "expiring_soon" && (
        <TerminalBadge color="amber">expiring</TerminalBadge>
      )}
      {rotation === "expired" && (
        <TerminalBadge color="red">expired</TerminalBadge>
      )}
      {variable.rotationFrequencyDays &&
        variable.rotationFrequencyDays > 0 &&
        rotation !== "expiring_soon" &&
        rotation !== "expired" && (
          <span className="inline-flex items-center gap-1 text-xs text-ink-subtle">
            <RotateCcw className="h-3 w-3" />
            {variable.rotationFrequencyDays}d
          </span>
        )}
      {tags?.map((tag) => (
        <TagBadge key={tag._id} name={tag.name} color={tag.color} />
      ))}
    </div>
  );
}
