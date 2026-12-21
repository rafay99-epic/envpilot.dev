"use client";

import { useState, use } from "react";
import type { Id } from "@convex/_generated/dataModel";
import { useAuthContext } from "@/components/auth";
import { TerminalLoading } from "@/components/dashboard/terminal-ui";
import {
  useProjectBySlug,
  useConvexUser,
  useOrganizationTags,
  useSharedForProject,
} from "@/hooks";
import { useFeatureGate } from "@/hooks/useFeatureGate";
import {
  ExportImportDialogs,
  ProjectDetailHeader,
  ProjectNotFound,
  ShareDialogs,
  SharedVariableDeleteDialog,
  SharedVariableEditDialog,
  UseSharedValueDialog,
  VariableCreateDialog,
  VariableDeleteDialog,
  VariableEditDialog,
  VariableHistoryDialog,
  VariablesFilterBar,
  VariablesPanel,
  type Variable,
} from "@/components/project-variables";
import type { SharingFilter } from "@/lib/shared-variables";

interface ProjectPageProps {
  params: Promise<{ slug: string }>;
}

export default function ProjectDetailPage({ params }: ProjectPageProps) {
  const { slug } = use(params);
  const { canDo, organization, user, capabilities } = useAuthContext();
  // Project actions follow the caller's resolved registry profile so custom
  // roles receive the same gates the Convex authorization layer enforces.
  const canCreateVariable = capabilities["project.variables.create"] === true;
  const canUpdateVariable = capabilities["project.variables.update"] === true;
  const canDeleteVariable = capabilities["project.variables.delete"] === true;
  const canSeeTrash =
    canDeleteVariable || capabilities["project.read"] === true;
  // Read access keeps the trash recovery route available to members who may
  // need to restore content they previously deleted.
  const canRequestVariable = capabilities["project.requests.submit"] === true;
  const canAddVariable = canCreateVariable || canRequestVariable;

  const orgId = organization?.id as Id<"organizations"> | undefined;

  const { allowed: showRotation } = useFeatureGate(orgId, "secret_rotation");
  const { allowed: canShare } = useFeatureGate(orgId, "secret_sharing");
  const { allowed: showTags } = useFeatureGate(orgId, "variable_tags");
  const { tags: tagsData } = useOrganizationTags(showTags ? orgId : undefined);
  const orgTags = showTags ? tagsData : [];

  // --- Convex: real-time data fetching (direct WebSocket, no API proxy) ---
  const { convexUserId } = useConvexUser(user?.id);

  const project = useProjectBySlug(orgId, slug);
  const isLoading = project === undefined && !!slug;
  const projectError = project === null ? new Error("Project not found") : null;

  const projectId = project?._id as Id<"projects"> | undefined;

  // --- Local UI state ---
  const [selectedEnvironment, setSelectedEnvironment] = useState<string>("all");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [sharingFilter, setSharingFilter] = useState<SharingFilter>(null);
  // The Shared / Own value filters only appear once the project has a
  // shared variable (or one is active, so it can be cleared).
  const sharedRows = useSharedForProject(projectId)?.rows;
  const showSharing =
    (sharedRows !== undefined && sharedRows.length > 0) ||
    sharingFilter !== null;

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showExportDrawer, setShowExportDrawer] = useState(false);
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [editingVariable, setEditingVariable] = useState<Variable | null>(null);
  const [deletingVariable, setDeletingVariable] = useState<Variable | null>(
    null
  );
  // Share drawer state
  const [sharingVariable, setSharingVariable] = useState<Variable | null>(null);
  // An own value of a shared key, about to give way to the shared value.
  const [rejoining, setRejoining] = useState<Variable | null>(null);

  // History modal state
  const [historyVariableId, setHistoryVariableId] = useState<string | null>(
    null
  );
  const [historyVariableKey, setHistoryVariableKey] = useState<string>("");
  const [historyVariableVersion, setHistoryVariableVersion] =
    useState<number>(0);

  const handleViewHistory = (variable: Variable) => {
    setHistoryVariableId(variable._id);
    setHistoryVariableKey(variable.key);
    setHistoryVariableVersion(variable.version);
  };

  if (isLoading) {
    return <TerminalLoading fullPage />;
  }

  if (!project) {
    return <ProjectNotFound error={projectError} />;
  }

  return (
    <div className="space-y-8">
      <ProjectDetailHeader project={project} canSeeTrash={canSeeTrash} />

      <VariablesFilterBar
        selectedEnvironment={selectedEnvironment}
        onSelectEnvironment={setSelectedEnvironment}
        sharingFilter={sharingFilter}
        onSharingFilterChange={setSharingFilter}
        showSharing={showSharing}
        showTags={showTags}
        tags={orgTags}
        selectedTags={selectedTags}
        setSelectedTags={setSelectedTags}
      />

      <VariablesPanel
        projectId={projectId}
        projectName={project.name}
        organizationId={orgId}
        convexUserId={convexUserId}
        tags={orgTags}
        selectedEnvironment={selectedEnvironment}
        selectedTags={selectedTags}
        sharingFilter={sharingFilter}
        capabilities={{
          canCreateVariable,
          canAddVariable,
          canUpdateVariable,
          canDeleteVariable,
          canShare,
        }}
        onCreate={() => setShowCreateModal(true)}
        onExport={() => setShowExportDrawer(true)}
        onImport={() => setShowImportDrawer(true)}
        onEditVariable={setEditingVariable}
        onDeleteVariable={setDeletingVariable}
        onViewHistory={handleViewHistory}
        onShareVariable={setSharingVariable}
        onUseShared={setRejoining}
      />

      <VariableCreateDialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        projectId={projectId}
        projectName={project.name}
        organizationId={orgId}
        canCreateVariable={canCreateVariable}
      />

      {/* Own and shared rows open different drawers; exactly one gets the row. */}
      <VariableEditDialog
        variable={editingVariable?.shared ? null : editingVariable}
        onClose={() => setEditingVariable(null)}
        projectId={projectId}
        projectName={project.name}
        organizationId={orgId}
        canUpdateVariable={canUpdateVariable}
        convexUserId={convexUserId}
        showRotation={showRotation}
        showTags={showTags}
        tags={orgTags}
      />

      <SharedVariableEditDialog
        variable={editingVariable?.shared ? editingVariable : null}
        onClose={() => setEditingVariable(null)}
        projectId={projectId}
        projectName={project.name}
        organizationId={orgId}
        canCreateVariable={canCreateVariable}
        canUpdateVariable={canUpdateVariable}
        showRotation={showRotation}
      />

      <VariableDeleteDialog
        variable={deletingVariable?.shared ? null : deletingVariable}
        onClose={() => setDeletingVariable(null)}
        projectId={projectId}
        organizationId={orgId}
      />

      <SharedVariableDeleteDialog
        variable={deletingVariable?.shared ? deletingVariable : null}
        onClose={() => setDeletingVariable(null)}
        projectId={projectId}
        projectName={project.name}
      />

      <UseSharedValueDialog
        variable={rejoining}
        onClose={() => setRejoining(null)}
        projectId={projectId}
        projectName={project.name}
      />

      <ExportImportDialogs
        projectId={projectId}
        projectName={project.name}
        organizationId={orgId}
        showExport={showExportDrawer}
        onCloseExport={() => setShowExportDrawer(false)}
        showImport={showImportDrawer}
        onCloseImport={() => setShowImportDrawer(false)}
      />

      <VariableHistoryDialog
        variableId={historyVariableId}
        variableKey={historyVariableKey}
        currentVersion={historyVariableVersion}
        onClose={() => {
          setHistoryVariableId(null);
          setHistoryVariableKey("");
          setHistoryVariableVersion(0);
        }}
        projectId={projectId}
        organizationId={orgId}
        convexUserId={convexUserId}
        canRollback={canDo("org:rollback_variable")}
      />

      <ShareDialogs
        sharingVariable={sharingVariable}
        onCloseSharingVariable={() => setSharingVariable(null)}
        projectId={projectId}
        organizationId={orgId}
      />
    </div>
  );
}
