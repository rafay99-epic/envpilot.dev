"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Download, Plus, Upload } from "lucide-react";
import type { Id } from "@convex/_generated/dataModel";
import { PageHeader } from "@envpilot/ui";
import { useAuthContext } from "@/components/auth";
import { Pagination } from "@/components/dashboard/pagination";
import {
  TerminalButton,
  TerminalButtonLink,
  TerminalEmptyState,
  TerminalLoading,
  TerminalWindow,
} from "@/components/dashboard/terminal-ui";
import {
  ChooseProjectModal,
  OrgVariableDialogs,
  OrgVariablesFilters,
  OrgVariablesTable,
  type OrgVariableAction,
} from "@/components/org-variables";
import {
  ExportImportDialogs,
  VariableCreateDialog,
} from "@/components/project-variables";
import {
  useConvexUser,
  useFeatureGate,
  useOrganizationTags,
  usePagination,
  useProjects,
} from "@/hooks";
import { useOrgVariables } from "@/hooks/useOrgVariables";
import { useRevealSecret } from "@/hooks/useRevealSecret";
import { createLogger } from "@/lib/logger";
import {
  listOrgVariables,
  ownOverlapsIn,
  projectsWithOwnValue,
  revealKey,
  rowRights,
  type OrgVariable,
  type OrgVariableFilters,
} from "@/lib/org-variables";
import VariablesLoading from "./loading";

const log = createLogger("app/dashboard/variables");

const ROWS_PER_PAGE = 50;

const NO_FILTERS: OrgVariableFilters = {
  search: "",
  projectId: "all",
  environment: "all",
  tagIds: [],
  sharing: "all",
};

export default function VariablesPage() {
  const { organization, user, capabilities, isLoading } = useAuthContext();
  const organizationId = organization?.id as Id<"organizations"> | undefined;
  const { convexUserId } = useConvexUser(user?.id);
  const { variables, isLoading: isLoadingVariables } = useOrgVariables(
    organizationId,
    convexUserId !== undefined
  );
  const { projects } = useProjects(organizationId, convexUserId);

  const canCreate = capabilities["project.variables.create"] === true;
  const canUpdate = capabilities["project.variables.update"] === true;
  const canDelete = capabilities["project.variables.delete"] === true;
  const canAdd = canCreate || capabilities["project.requests.submit"] === true;
  const { allowed: showRotation } = useFeatureGate(
    organizationId,
    "secret_rotation"
  );
  const { allowed: showTags } = useFeatureGate(organizationId, "variable_tags");
  const { tags: allTags } = useOrganizationTags(
    showTags ? organizationId : undefined
  );
  const tags = showTags ? allTags : [];
  const tagsById = new Map(tags.map((tag) => [tag._id, tag]));

  const [picked, setFilters] = useState(NO_FILTERS);
  const filteredProject = projects.find(
    (project) => project._id === picked.projectId
  );
  // A picked project that was deleted meanwhile no longer filters anything.
  const filters = filteredProject ? picked : { ...picked, projectId: "all" };
  const [action, setAction] = useState<OrgVariableAction | null>(null);
  const [isChoosing, setIsChoosing] = useState(false);
  const [addingTo, setAddingTo] = useState<Id<"projects"> | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const { revealedValues, revealingIds, reveal } = useRevealedValues();

  const visible = listOrgVariables(
    variables,
    filters,
    new Map(tags.map((tag) => [tag._id, tag.name]))
  );
  const pagination = usePagination(visible, { pageSize: ROWS_PER_PAGE });
  const environments = [
    ...new Set(variables.flatMap((variable) => variable.environments)),
  ].sort();
  const createIn = projects.find((project) => project._id === addingTo);

  const openAction = (
    kind: OrgVariableAction["kind"],
    variable: OrgVariable
  ) => {
    setAction({ kind, variable, filteredProjectId: filteredProject?._id });
  };

  const startAdding = () => {
    const only = projects.length === 1 ? projects[0] : undefined;
    const target = filteredProject ?? only;
    if (target) setAddingTo(target._id);
    else setIsChoosing(true);
  };

  if (isLoading) return <VariablesLoading />;
  if (!organization) return <NoOrganization />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
          cmd="envpilot variable list"
          title="Environment Variables"
          description="Every variable you can see, in every project."
        />
        <div className="flex items-center gap-2">
          {filteredProject && (
            <TerminalButton
              variant="secondary"
              onClick={() => setShowExport(true)}
            >
              <Download className="h-4 w-4" />
              Export
            </TerminalButton>
          )}
          {filteredProject && canCreate && (
            <TerminalButton
              variant="secondary"
              onClick={() => setShowImport(true)}
            >
              <Upload className="h-4 w-4" />
              Import
            </TerminalButton>
          )}
          {canAdd && projects.length > 0 && (
            <TerminalButton onClick={startAdding}>
              <Plus className="h-4 w-4" />
              Add Variable
            </TerminalButton>
          )}
        </div>
      </div>

      <OrgVariablesFilters
        filters={filters}
        onChange={(change) =>
          setFilters((current) => ({ ...current, ...change }))
        }
        projects={projects}
        environments={environments}
        tags={tags}
      />

      {visible.length === 0 ? (
        <NoRows
          isLoading={isLoadingVariables}
          hasVariables={variables.length > 0}
          onAdd={canAdd && projects.length > 0 ? startAdding : undefined}
        />
      ) : (
        <TerminalWindow title=".env">
          <OrgVariablesTable
            variables={pagination.pageItems}
            ownValueIn={projectsWithOwnValue(variables, filters.environment)}
            tagsById={tagsById}
            revealedValues={revealedValues}
            revealingIds={revealingIds}
            rightsFor={(variable) =>
              rowRights(
                variable,
                { canCreate, canUpdate, canDelete },
                filteredProject &&
                  ownOverlapsIn(variables, variable, filteredProject._id)
              )
            }
            onReveal={reveal}
            onEdit={(variable) => openAction("edit", variable)}
            onDelete={(variable) => openAction("delete", variable)}
          />
          {/* Rows still loading would move others between pages. */}
          {isLoadingVariables ? (
            <p
              role="status"
              className="border-t border-line px-5 py-3 text-xs text-ink-subtle"
            >
              Loading the rest...
            </p>
          ) : (
            <Pagination
              {...pagination}
              onNextPage={pagination.nextPage}
              onPrevPage={pagination.prevPage}
              onGoToPage={pagination.goToPage}
            />
          )}
        </TerminalWindow>
      )}

      <OrgVariableDialogs
        action={action}
        variables={variables}
        onClose={() => setAction(null)}
        organizationId={organizationId}
        convexUserId={convexUserId}
        canCreateVariable={canCreate}
        canUpdateVariable={canUpdate}
        showRotation={showRotation}
        showTags={showTags}
        tags={tags}
      />
      <ChooseProjectModal
        isOpen={isChoosing}
        onClose={() => setIsChoosing(false)}
        projects={projects}
        onChoose={(projectId) => {
          setIsChoosing(false);
          setAddingTo(projectId);
        }}
      />
      {createIn && (
        <VariableCreateDialog
          isOpen
          onClose={() => setAddingTo(null)}
          projectId={createIn._id}
          projectName={createIn.name}
          organizationId={organizationId}
          canCreateVariable={canCreate}
        />
      )}
      {filteredProject && (
        <ExportImportDialogs
          projectId={filteredProject._id}
          projectName={filteredProject.name}
          organizationId={organizationId}
          showExport={showExport}
          onCloseExport={() => setShowExport(false)}
          showImport={showImport}
          onCloseImport={() => setShowImport(false)}
        />
      )}
    </div>
  );
}

function useRevealedValues() {
  const revealSecret = useRevealSecret();
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>(
    {}
  );
  const [revealingIds, setRevealingIds] = useState<ReadonlySet<string>>(
    new Set()
  );

  const reveal = async (variable: OrgVariable) => {
    const key = revealKey(variable);
    if (revealedValues[key] !== undefined || !variable.vaultRef) return;
    setRevealingIds((current) => new Set(current).add(variable._id));
    try {
      const value = await revealSecret(variable.vaultRef);
      setRevealedValues((current) => ({ ...current, [key]: value }));
    } catch (err) {
      log.error("variable_reveal_failed", { variableId: variable._id }, err);
      toast.error("Failed to reveal variable value.");
    }
    // After the try/catch, not in a `finally`: React Compiler bails on those.
    setRevealingIds((current) => {
      const next = new Set(current);
      next.delete(variable._id);
      return next;
    });
  };

  return { revealedValues, revealingIds, reveal };
}

function NoRows({
  isLoading,
  hasVariables,
  onAdd,
}: {
  isLoading: boolean;
  hasVariables: boolean;
  onAdd?: () => void;
}) {
  // Rows still on their way may match, so nothing is called empty yet.
  if (isLoading) return <TerminalLoading />;
  return (
    <TerminalWindow title="variables">
      <TerminalEmptyState
        command="envpilot variable list"
        message={
          hasVariables
            ? "No matching variables. Try adjusting your search or filters."
            : "No variables yet. Add your first environment variable to get started."
        }
        action={
          !hasVariables && onAdd
            ? { label: "Add Variable", onClick: onAdd }
            : undefined
        }
      />
    </TerminalWindow>
  );
}

function NoOrganization() {
  return (
    <div className="flex flex-col items-center justify-center py-12">
      <p className="font-mono text-sm text-ink-subtle">
        <span className="text-accent">$</span> envpilot variable list
      </p>
      <p className="mt-2 text-sm text-ink-muted">
        Select or create an organization to manage variables.
      </p>
      <TerminalButtonLink href="/organizations" className="mt-6">
        Manage Organizations
      </TerminalButtonLink>
    </div>
  );
}
