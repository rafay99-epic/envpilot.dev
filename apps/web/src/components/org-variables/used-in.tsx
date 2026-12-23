import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown, Link2 } from "lucide-react";
import { listNames } from "@/lib/shared-variables";
import type { OrgVariable } from "@/lib/org-variables";

/**
 * Which projects read a variable: one by name, or how many share it. The
 * names open inside the row: the table scrolls sideways, so it would cut off
 * a tooltip.
 */
export function UsedIn({
  variable,
  ownValueIn,
}: {
  variable: OrgVariable;
  /** Projects that use their own value instead of this shared one. */
  ownValueIn: readonly string[];
}) {
  const namesId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { shared } = variable;
  if (!shared) {
    return (
      <Link
        href={`/dashboard/projects/${variable.projectSlug}`}
        className="text-sm text-ink transition-colors hover:text-accent"
      >
        {variable.projectName}
      </Link>
    );
  }
  const names = shared.projects.map((project) => project.name);
  const count = names.length + shared.hiddenCount;
  const others = [
    ...(shared.hiddenCount > 0
      ? [`${shared.hiddenCount} where you cannot see it`]
      : []),
    ...(shared.everyProject ? ["new projects"] : []),
  ];
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={namesId}
          onClick={() => setIsOpen(!isOpen)}
          data-testid="shared-pill"
          className="inline-flex items-center gap-1 rounded-full bg-surface-raised px-2 py-0.5 text-xs font-medium text-ink-muted transition-colors hover:text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
        >
          <Link2 className="h-3 w-3" aria-hidden="true" />
          {shared.everyProject
            ? "All projects"
            : `${count} ${count === 1 ? "project" : "projects"}`}
          <ChevronDown
            className={`h-3 w-3 transition-transform ${isOpen ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
        {ownValueIn.length > 0 && (
          <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
            {ownValueIn.length === 1
              ? `${ownValueIn[0]} has its own`
              : `${ownValueIn.length} have their own`}
          </span>
        )}
      </div>
      <div
        id={namesId}
        hidden={!isOpen}
        className="mt-1.5 max-w-72 space-y-1 text-xs whitespace-normal text-ink-muted"
      >
        <p>
          {listNames(names)}
          {others.length > 0 && `, plus ${listNames(others)}`}
        </p>
        {ownValueIn.length > 1 && (
          <p className="text-info">Own value: {listNames(ownValueIn)}</p>
        )}
      </div>
    </div>
  );
}
