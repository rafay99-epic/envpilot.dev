"use client";

import type { Dispatch, SetStateAction } from "react";
import { TagFilter } from "@/components/variables";
import { ENVIRONMENTS } from "@/constants/project";
import type { Tag } from "@/hooks";
import type { SharingFilter } from "@/lib/shared-variables";

const SHARING_FILTERS = [
  { value: "shared", label: "Shared" },
  { value: "own", label: "Own value" },
] as const;

function filterClasses(selected: boolean): string {
  return selected
    ? "bg-accent-soft text-accent ring-1 ring-accent-line"
    : "bg-surface-raised text-ink-muted hover:bg-surface-hover hover:text-ink";
}

// Environment tab group, the Shared / Own value filters, and the optional tag
// filter above the list.
export function VariablesFilterBar({
  selectedEnvironment,
  onSelectEnvironment,
  sharingFilter,
  onSharingFilterChange,
  showSharing,
  showTags,
  tags,
  selectedTags,
  setSelectedTags,
}: {
  selectedEnvironment: string;
  onSelectEnvironment: (environment: string) => void;
  sharingFilter: SharingFilter;
  onSharingFilterChange: (filter: SharingFilter) => void;
  /** Only once the project has a shared variable (or a filter is active). */
  showSharing: boolean;
  showTags: boolean;
  tags: Tag[];
  selectedTags: string[];
  setSelectedTags: Dispatch<SetStateAction<string[]>>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      {/* A button group, not a form control, so it gets a labelled group
          rather than a <label htmlFor>. */}
      <span
        id="environment-filter-label"
        className="text-sm font-medium text-ink-muted"
      >
        Environment:
      </span>
      <div
        role="group"
        aria-labelledby="environment-filter-label"
        className="flex gap-2"
      >
        <button
          onClick={() => onSelectEnvironment("all")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${filterClasses(selectedEnvironment === "all")}`}
        >
          All
        </button>
        {ENVIRONMENTS.map((env) => (
          <button
            key={env}
            onClick={() => onSelectEnvironment(env)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium capitalize transition-colors ${filterClasses(selectedEnvironment === env)}`}
          >
            {env}
          </button>
        ))}
      </div>
      {showSharing && (
        <div
          role="group"
          aria-label="Sharing"
          className="flex gap-2 border-l pl-4 border-line"
        >
          {SHARING_FILTERS.map((filter) => (
            <button
              key={filter.value}
              onClick={() =>
                onSharingFilterChange(
                  sharingFilter === filter.value ? null : filter.value
                )
              }
              aria-pressed={sharingFilter === filter.value}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${filterClasses(sharingFilter === filter.value)}`}
            >
              {filter.label}
            </button>
          ))}
        </div>
      )}
      {showTags && tags.length > 0 && (
        <TagFilter
          tags={tags}
          selectedTagIds={selectedTags}
          onToggleTag={(tagId) =>
            setSelectedTags((prev) =>
              prev.includes(tagId)
                ? prev.filter((id) => id !== tagId)
                : [...prev, tagId]
            )
          }
          onClearAll={() => setSelectedTags([])}
        />
      )}
    </div>
  );
}
