import { Search } from "lucide-react";
import {
  TerminalInput,
  TerminalSelect,
} from "@/components/dashboard/terminal-ui";
import { TagFilter } from "@/components/variables";
import { Segmented } from "@/components/variables/projects-field";
import type { Tag } from "@/hooks";
import type { OrgSharingFilter, OrgVariableFilters } from "@/lib/org-variables";

const SHARING_OPTIONS: ReadonlyArray<{
  value: OrgSharingFilter;
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "shared", label: "Shared" },
  { value: "single", label: "One project" },
];

export function OrgVariablesFilters({
  filters,
  onChange,
  projects,
  environments,
  tags,
}: {
  filters: OrgVariableFilters;
  onChange: (change: Partial<OrgVariableFilters>) => void;
  projects: readonly { _id: string; name: string }[];
  environments: readonly string[];
  tags: Tag[];
}) {
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
      <div className="relative flex-1 lg:min-w-60">
        <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
        <TerminalInput
          type="text"
          aria-label="Search variables"
          placeholder="Search by key, project or tag..."
          value={filters.search}
          onChange={(e) => onChange({ search: e.target.value })}
          className="pl-10"
        />
      </div>
      <TerminalSelect
        aria-label="Project"
        value={filters.projectId}
        onChange={(e) => onChange({ projectId: e.target.value })}
      >
        <option value="all">All Projects</option>
        {projects.map((project) => (
          <option key={project._id} value={project._id}>
            {project.name}
          </option>
        ))}
      </TerminalSelect>
      <TerminalSelect
        aria-label="Environment"
        value={filters.environment}
        onChange={(e) => onChange({ environment: e.target.value })}
      >
        <option value="all">All Environments</option>
        {environments.map((environment) => (
          <option key={environment} value={environment}>
            {environment}
          </option>
        ))}
      </TerminalSelect>
      <Segmented
        label="Sharing"
        options={SHARING_OPTIONS}
        value={filters.sharing}
        onChange={(sharing) => onChange({ sharing })}
      />
      {tags.length > 0 && (
        <TagFilter
          tags={tags}
          selectedTagIds={[...filters.tagIds]}
          onToggleTag={(tagId) =>
            onChange({
              tagIds: filters.tagIds.includes(tagId)
                ? filters.tagIds.filter((id) => id !== tagId)
                : [...filters.tagIds, tagId],
            })
          }
          onClearAll={() => onChange({ tagIds: [] })}
        />
      )}
    </div>
  );
}
