"use client";

import { useId } from "react";
import { Link2 } from "lucide-react";
import type { Id } from "@convex/_generated/dataModel";
import {
  listNames,
  otherSharingProjects,
  reachesOnlyOne,
  type SharedRow,
} from "@/lib/shared-variables";

/**
 * Grey "N projects" pill on a shared row, styled like the version pill. Hover
 * or focus lists the projects it reaches.
 */
export function SharedPill({
  row,
  projectName,
}: {
  row: SharedRow;
  projectName: string;
}) {
  const tooltipId = useId();
  const count = row.reachedProjects.length;
  return (
    <span className="group relative inline-flex">
      {/* A button so keyboard users can focus it and read the tooltip. */}
      <button
        type="button"
        aria-describedby={tooltipId}
        data-testid="shared-pill"
        className="inline-flex cursor-default items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium bg-surface-raised text-ink-muted focus:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
      >
        <Link2 className="h-3 w-3" aria-hidden="true" />
        {/* An all-projects row also reaches projects created later, so a
            count of today's projects would undersell it. */}
        {row.reach === "all"
          ? "All projects"
          : `${count} ${count === 1 ? "project" : "projects"}`}
      </button>
      <span
        id={tooltipId}
        role="tooltip"
        className="pointer-events-none invisible absolute left-full top-[-6px] z-20 ml-2.5 w-56 rounded-lg border px-2.5 py-2 text-xs opacity-0 shadow-xl transition-opacity border-line-strong bg-surface-raised text-ink-muted group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
      >
        <span className="block font-medium text-ink">
          Same value in {count} {count === 1 ? "project" : "projects"}
          {row.reach === "all" ? ", and new ones" : ""}
        </span>
        {listNames(row.reachedProjects.map((project) => project.name))}
        <span className="block text-ink-subtle">
          {reachesOnlyOne(row)
            ? "Edit here to change it."
            : `Edit here to change all, or just ${projectName}.`}
        </span>
      </span>
    </span>
  );
}

/** Blue pill on a project's own value for a shared key. */
export function OwnValuePill({
  rows,
  projectId,
}: {
  /** Every shared row the own value shadows. */
  rows: readonly SharedRow[];
  projectId: Id<"projects"> | undefined;
}) {
  const others = projectId ? otherSharingProjects(rows, projectId) : 0;
  return (
    <>
      <span className="rounded-full px-2 py-0.5 text-xs font-medium bg-info-soft text-info">
        Own value
      </span>
      {others > 0 && (
        <span className="text-xs text-ink-subtle">
          {others} other {others === 1 ? "project shares" : "projects share"}{" "}
          {rows.length === 1 ? "one value" : "it"}
        </span>
      )}
    </>
  );
}
