import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import type { ApiService, SecretFileRow } from "./api";
import { FileProtectionService } from "./fileProtection";
import { ClipboardGuardService } from "./clipboardGuard";
import { ConvexService } from "./convex";
import { isOwnedBy, type StorageService } from "../utils/storage";
import {
  getEnvironment,
  getTargetFile,
  shouldPreventCopyOnRevoke,
} from "../utils/config";
import {
  normalizePath,
  pathKey,
  pathsEqual,
  toPlatformPath,
  isPathInside,
} from "../utils/paths";
import {
  materialiseSecretFiles,
  resolveInsideRoot,
  selectSecretFiles,
} from "./secretFiles";
import { expandsDollarSigns, formatEnvValue, toComment } from "../utils/dotenv";
import { SingleFlight } from "../utils/singleFlight";
import { envFileNamesFor } from "../utils/envFiles";
import {
  recordManagedFile,
  forgetManagedFile,
  getManifestPath,
  hashContent,
  readManifest,
  releaseProjectFiles,
  writeManagedFile,
  splitLocal,
  wrapLocal,
  type ManagedFileEntry,
  type ReleaseResult,
} from "../utils/managedFiles";
import {
  normalizeOrgRole,
  fileProtectionMode,
  type ProjectAccess as RoleAccess,
  type ProtectionMode,
} from "../roles";
import type {
  LinkedProject,
  LinkedProjectInfo,
  LinkedProjectV2,
  LinkedDirectory,
  SyncResult,
  EnvironmentVariable,
  ConflictCheckResult,
  LinkDirectoryOptions,
} from "../types";

export type SyncConnectionState = "connected" | "reconnecting" | "disconnected";

const ENV_FILE_HEADER = `# Envpilot - Synced Environment Variables
# DO NOT EDIT MANUALLY - Changes will be overwritten on next sync
# Project: {projectName}
# Environment: {environment}
# Synced at: {syncedAt}
#
# To modify variables, use the Envpilot dashboard.

`;

const ENV_FILE_MARKER = "# Envpilot - Synced Environment Variables";

const ENV_FILE_MODES = { writable: 0o600, readonly: 0o400 };

function assertTrustedWorkspace(): void {
  if (!vscode.workspace.isTrusted) {
    throw new Error(
      "This workspace is in Restricted Mode. Envpilot will not write secrets here. Trust the workspace to sync."
    );
  }
}

function renderEnvFile({
  projectName,
  environment,
  variables,
  local = null,
  expandsDollar,
}: {
  projectName: string;
  environment: string;
  variables: ReadonlyArray<
    Pick<EnvironmentVariable, "key" | "value" | "description" | "isSensitive">
  >;
  local?: string | null;
  expandsDollar: boolean;
}): string {
  let content = ENV_FILE_HEADER.replace("{projectName}", () =>
    singleLine(projectName)
  )
    .replace("{environment}", () => singleLine(environment))
    .replace("{syncedAt}", new Date().toISOString());
  if (local?.trim()) content += `${wrapLocal(local)}\n`;
  const sections = [
    { title: "# Application Variables", sensitive: false },
    { title: "# Sensitive Variables (secrets)", sensitive: true },
  ];
  for (const { title, sensitive } of sections) {
    const section = variables.filter((v) => v.isSensitive === sensitive);
    if (section.length === 0) continue;
    content += `${title}\n`;
    for (const variable of section) {
      if (variable.description) content += toComment(variable.description);
      content += `${variable.key}=${formatEnvValue(variable.value, expandsDollar)}\n`;
    }
    if (!sensitive) content += "\n";
  }
  return content;
}

async function readLocalVariables(filePath: string): Promise<string | null> {
  let content: string;
  try {
    content = await fs.readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const { local, isDamaged } = splitLocal(content);
  if (isDamaged) {
    throw new Error(
      `${filePath} has a damaged "Your own variables" section, so it was not overwritten. Put its first and last comment lines back, or move your variables to another file.`
    );
  }
  if (local !== null) return local;
  return content.startsWith(ENV_FILE_MARKER) ? null : content;
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

const CHANGE_DELAY_MS = 2000;
const FIRST_LOOK_DELAY_MS = 50;

function isInWorkspace(directory: LinkedDirectory): boolean {
  return (vscode.workspace.workspaceFolders ?? []).some((folder) =>
    isPathInside(directory.directoryPath, folder.uri.fsPath)
  );
}

function isFileOf(
  directory: LinkedDirectory,
  entry: ManagedFileEntry,
  projectId: string
): boolean {
  if (entry.projectIds && !entry.projectIds.includes(projectId)) return false;
  if (entry.root && entry.lastWriter === projectId) {
    return pathsEqual(entry.root, directory.directoryPath);
  }
  if (entry.projectIds) {
    return isPathInside(entry.path, toPlatformPath(directory.directoryPath));
  }
  return isEnvFileOf(directory, entry.path);
}

function isEnvFileOf(directory: LinkedDirectory, filePath: string): boolean {
  const directoryPath = toPlatformPath(directory.directoryPath);
  return [...envFileNamesFor(directory).values(), directory.targetFile].some(
    (name) => {
      const file = path.resolve(directoryPath, name);
      return (
        pathsEqual(file, filePath) || filePath.startsWith(`${file}.backup-`)
      );
    }
  );
}

function isHeldBy(
  other: LinkedDirectory,
  released: LinkedDirectory,
  entry: ManagedFileEntry
): boolean {
  if (isEnvFileOf(other, entry.path)) return true;
  if (isEnvFileOf(released, entry.path)) return false;
  if (pathsEqual(other.directoryPath, released.directoryPath)) {
    const isUsed = (environment: string) =>
      other.environments.includes(environment);
    return entry.environments
      ? entry.environments.some(isUsed)
      : released.environments.every(isUsed);
  }
  return (
    !entry.root && isPathInside(entry.path, toPlatformPath(other.directoryPath))
  );
}

export class SyncService {
  private api: ApiService;
  private storage: StorageService;
  private convexService: ConvexService | null = null;
  private fileProtection: FileProtectionService | null = null;
  private clipboardGuard: ClipboardGuardService | null = null;
  private metadataSubIds: string[] = [];
  private syncedState = new Map<string, string>();
  private pendingState = new Map<
    string,
    { states: Map<string, string>; arrivedAt: number }
  >();
  private syncDebounceTimers = new Map<string, NodeJS.Timeout>();
  private lastSyncStartedAt = new Map<string, number>();
  private isWatching = false;
  readonly writtenDirectories = new Set<string>();
  private syncFlight = new SingleFlight();
  private refreshSubscriptionsQueue: Promise<void> = Promise.resolve();
  private connectionState: SyncConnectionState = "disconnected";
  private _onSyncComplete = new vscode.EventEmitter<SyncResult>();
  private _onPermissionRevoked = new vscode.EventEmitter<
    LinkedProject | LinkedProjectV2
  >();
  private _onConnectionStateChanged =
    new vscode.EventEmitter<SyncConnectionState>();

  readonly onSyncComplete = this._onSyncComplete.event;
  readonly onPermissionRevoked = this._onPermissionRevoked.event;
  readonly onConnectionStateChanged = this._onConnectionStateChanged.event;

  constructor(api: ApiService, storage: StorageService) {
    this.api = api;
    this.storage = storage;
  }

  setConvexService(convexService: ConvexService): void {
    this.convexService = convexService;
  }

  setFileProtection(fileProtection: FileProtectionService): void {
    this.fileProtection = fileProtection;
  }

  setClipboardGuard(clipboardGuard: ClipboardGuardService): void {
    this.clipboardGuard = clipboardGuard;
  }

  startPeriodicSync(): void {
    this.isWatching = true;
    const task = this.refreshSubscriptionsQueue.then(() =>
      this.setupMetadataSubscriptions()
    );
    this.refreshSubscriptionsQueue = task.catch(() => {});
  }

  private async setupMetadataSubscriptions(): Promise<void> {
    const convex = this.convexService;
    if (!convex) return;
    if (this.metadataSubIds.length > 0) return;

    const linkedProjects = await this.storage.getLinkedProjectsV2();
    if (!this.isWatching) return;

    for (const project of linkedProjects) {
      for (const directory of project.directories) {
        if (!isInWorkspace(directory)) continue;
        const env =
          directory.environments.length === 1
            ? directory.environments[0]
            : undefined;

        this.metadataSubIds.push(
          convex.subscribeToVariableMetadata(
            project.projectId,
            env,
            (metadata) =>
              this.observe(
                project,
                directory,
                "variables",
                metadata.map((m) => `${m.key}:${m.version}`).join()
              )
          ),
          convex.subscribeToSecretFiles(project.projectId, (files) =>
            this.observe(
              project,
              directory,
              "files",
              selectSecretFiles(files, directory.environments)
                .map((f) => `${f._id}:${f.version}:${f.path}`)
                .join()
            )
          )
        );
      }
    }
  }

  private observe(
    project: LinkedProjectV2,
    directory: LinkedDirectory,
    source: "variables" | "files",
    state: string
  ): void {
    const key = this.hashKey(project.projectId, directory.directoryPath);
    const states = this.pendingState.get(key)?.states ?? new Map();
    if (
      !states.has(source) &&
      this.syncedState.get(`${key}|${source}`) === state
    ) {
      return;
    }
    this.pendingState.set(key, {
      states: states.set(source, state),
      arrivedAt: performance.now(),
    });
    clearTimeout(this.syncDebounceTimers.get(key));
    this.syncDebounceTimers.set(
      key,
      setTimeout(
        () => {
          this.syncDebounceTimers.delete(key);
          void this.applyPending(project, directory, key);
        },
        this.lastSyncStartedAt.has(key) ? CHANGE_DELAY_MS : FIRST_LOOK_DELAY_MS
      )
    );
  }

  private async applyPending(
    project: LinkedProjectV2,
    directory: LinkedDirectory,
    key: string
  ): Promise<void> {
    await this.syncFlight.wait(`sync:${key}`);
    const pending = this.pendingState.get(key);
    if (!pending) return;
    this.pendingState.delete(key);

    const lastStart = this.lastSyncStartedAt.get(key) ?? -1;
    if (lastStart < pending.arrivedAt) {
      for (const source of pending.states.keys()) {
        this.syncedState.delete(`${key}|${source}`);
      }
      const { success } = await this.syncDirectory(project, directory);
      if (!success) return;
    }
    for (const [source, state] of pending.states) {
      this.syncedState.set(`${key}|${source}`, state);
    }
  }

  async refreshSubscriptions(): Promise<void> {
    if (!this.isWatching) return;
    const task = this.refreshSubscriptionsQueue.then(() =>
      this.doRefreshSubscriptions()
    );
    this.refreshSubscriptionsQueue = task.catch(() => {});
    return task;
  }

  private async doRefreshSubscriptions(): Promise<void> {
    this.teardownMetadataSubscriptions();
    await this.setupMetadataSubscriptions();
  }

  private teardownMetadataSubscriptions(): void {
    if (!this.convexService) return;
    for (const subId of this.metadataSubIds) {
      this.convexService.unsubscribe(subId);
    }
    this.metadataSubIds = [];

    for (const timer of this.syncDebounceTimers.values()) {
      clearTimeout(timer);
    }
    this.syncDebounceTimers.clear();
    this.pendingState.clear();
  }

  private hashKey(projectId: string, directoryPath: string): string {
    return `${projectId}:${pathKey(directoryPath)}`;
  }

  private forgetSyncedState(projectId: string, directoryPath?: string): void {
    const exact =
      directoryPath === undefined
        ? undefined
        : this.hashKey(projectId, directoryPath);
    const isForgotten = (key: string) =>
      exact === undefined
        ? key.startsWith(`${projectId}:`)
        : key === exact || key.startsWith(`${exact}|`);
    for (const key of this.syncedState.keys()) {
      if (isForgotten(key)) this.syncedState.delete(key);
    }
    for (const key of this.lastSyncStartedAt.keys()) {
      if (isForgotten(key)) this.lastSyncStartedAt.delete(key);
    }
  }

  stopPeriodicSync(): void {
    this.teardownMetadataSubscriptions();
    this.isWatching = false;
    this.syncedState.clear();
    this.lastSyncStartedAt.clear();
  }

  async syncMissedDirectories(): Promise<void> {
    if (!this.isWatching) return;
    const projects = await this.storage.getLinkedProjectsV2();
    await Promise.all(
      projects.flatMap((project) =>
        project.directories
          .filter(
            (directory) =>
              isInWorkspace(directory) &&
              !this.lastSyncStartedAt.has(
                this.hashKey(project.projectId, directory.directoryPath)
              )
          )
          .map((directory) => this.syncDirectory(project, directory))
      )
    );
  }

  pause(): void {
    this.isWatching = false;
    if (this.metadataSubIds.length === 0) return;
    this.teardownMetadataSubscriptions();
  }

  resume(): void {
    if (this.metadataSubIds.length > 0) return;
    this.startPeriodicSync();
  }

  private async handlePermissionRevoked(
    project: LinkedProject,
    reason: string
  ): Promise<void> {
    this._onPermissionRevoked.fire(project);

    await this.deleteEnvFile(project);

    await this.storage.removeLinkedProject(
      project.projectId,
      project.workspacePath
    );

    vscode.window.showWarningMessage(
      `Access revoked for "${project.projectName}": ${reason}. The synced .env file has been removed.`,
      "OK"
    );
  }

  async syncProject(project: LinkedProject): Promise<SyncResult> {
    try {
      if (project.expiresAt && Date.now() > project.expiresAt) {
        await this.handlePermissionRevoked(project, "Access token expired");
        return {
          success: false,
          variablesCount: 0,
          targetFile: project.targetFile,
          error: "Access token expired",
        };
      }

      const variables = await this.api.getVariables(
        project.projectId,
        project.environment
      );

      await this.writeEnvFile(project, variables);

      await this.syncSecretFiles(
        project.projectId,
        [project.environment],
        project.workspacePath
      );

      await this.storage.updateLinkedProject(
        project.projectId,
        project.workspacePath,
        {
          lastSyncedAt: Date.now(),
        }
      );

      await this.persistUnsyncFlag(project.projectId);

      const result: SyncResult = {
        success: true,
        variablesCount: variables.length,
        targetFile: project.targetFile,
      };

      this._onSyncComplete.fire(result);
      return result;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      const result: SyncResult = {
        success: false,
        variablesCount: 0,
        targetFile: project.targetFile,
        error: errorMessage,
      };

      this._onSyncComplete.fire(result);
      return result;
    }
  }

  async syncCurrentWorkspace(): Promise<SyncResult | null> {
    const workspacePath = this.getCurrentWorkspacePath();
    if (!workspacePath) {
      vscode.window.showWarningMessage("No workspace folder open");
      return null;
    }

    const linkedProject =
      await this.storage.getLinkedProjectForWorkspace(workspacePath);
    if (!linkedProject) {
      vscode.window.showWarningMessage(
        'No project linked to this workspace. Use "Envpilot: Link Project" to link a project.'
      );
      return null;
    }

    return this.syncProject(linkedProject);
  }

  private async syncSecretFiles(
    projectId: string,
    environments: string[],
    root: string | undefined,
    force = false,
    forcePaths?: string[]
  ): Promise<void> {
    if (!root) return;
    assertTrustedWorkspace();

    try {
      const listed = await this.api.listSecretFiles(projectId);
      if (!forcePaths) {
        await this.removeUnlistedSecretFiles(
          projectId,
          environments,
          root,
          listed
        );
      }
      const result = await materialiseSecretFiles(
        this.api,
        listed,
        environments,
        root,
        {
          force,
          forcePaths,
          setSyncing: (syncing) => this.fileProtection?.setSyncing(syncing),
          isUntouchedCopy: async (absolutePath) => {
            const entry = (await readManifest(getManifestPath())).find((e) =>
              pathsEqual(e.path, absolutePath)
            );
            return (
              entry?.root !== undefined &&
              pathsEqual(entry.root, root) &&
              entry.lastWriter === projectId &&
              entry.sha256 === hashContent(await fs.readFile(absolutePath))
            );
          },
          onWritten: async (file, contents) => {
            await recordManagedFile(file.absolutePath, contents, undefined, {
              mode: "strict-readonly",
              projectId,
              root,
              environments: file.environments,
              fromServer: true,
            });

            this.clipboardGuard?.protectFile(
              file.absolutePath,
              "strict-readonly"
            );

            this.fileProtection?.watchFile(
              file.absolutePath,
              () =>
                this.syncFlight.run(
                  `sync:${projectId}:${pathKey(root)}:${file.path}`,
                  () =>
                    this.syncSecretFiles(projectId, environments, root, true, [
                      file.path,
                    ])
                ),
              "strict-readonly",
              { writable: 0o600, readonly: file.numericMode }
            );
          },
        }
      );

      if (result.conflicts.length > 0) {
        void vscode.window.showWarningMessage(
          `Envpilot: ${result.conflicts.length} secret file(s) differ locally and were not overwritten: ${result.conflicts.join(", ")}`
        );
      }
      if (result.failed.length > 0) {
        void vscode.window.showWarningMessage(
          `Envpilot: could not write ${result.failed.length} secret file(s). ${result.failed[0]?.message ?? ""}`
        );
      }
    } catch (error) {
      console.warn(
        `[envpilot] secret file sync failed: ${
          error instanceof Error ? error.message : "unknown"
        }`
      );
    }
  }

  private async removeUnlistedSecretFiles(
    projectId: string,
    environments: string[],
    root: string,
    listed: SecretFileRow[]
  ): Promise<void> {
    const project = await this.storage.getLinkedProjectV2(projectId);
    const expected = new Set<string>();
    for (const directory of [
      { directoryPath: root, environments },
      ...(project?.directories ?? []),
    ]) {
      for (const file of selectSecretFiles(listed, directory.environments)) {
        try {
          expected.add(
            pathKey(resolveInsideRoot(directory.directoryPath, file.path))
          );
        } catch {}
      }
    }

    const isUnlisted = (entry: ManagedFileEntry) =>
      entry.projectIds?.includes(projectId) === true &&
      (entry.fromServer ||
        (entry.mode === "strict-readonly" &&
          !path.basename(entry.path).startsWith(".env"))) &&
      (entry.root
        ? pathsEqual(entry.root, root)
        : isPathInside(entry.path, root)) &&
      !expected.has(pathKey(entry.path)) &&
      !project?.directories.some((d) => isEnvFileOf(d, entry.path));
    if (!(await readManifest(getManifestPath())).some(isUnlisted)) return;

    await releaseProjectFiles(projectId, isUnlisted, (filePath) => {
      this.fileProtection?.unwatchFile(filePath);
      this.clipboardGuard?.unprotectFile(filePath);
    });
  }

  private async writeEnvFile(
    project: LinkedProject,
    variables: EnvironmentVariable[]
  ): Promise<void> {
    assertTrustedWorkspace();
    const envFilePath = path.resolve(project.workspacePath, project.targetFile);
    if (!isPathInside(envFilePath, project.workspacePath)) {
      throw new Error("Target file path must be within workspace");
    }
    await this.writeManagedEnvFile(
      envFilePath,
      renderEnvFile({
        projectName: project.projectName,
        environment: project.environment,
        variables,
        expandsDollar: await expandsDollarSigns(project.workspacePath),
      }),
      project.projectId,
      project.workspacePath,
      this.resolveProtectionMode(project.projectId, variables),
      async () => {
        await this.syncProject(project);
      }
    );
  }

  private async writeManagedEnvFile(
    filePath: string,
    content: string,
    projectId: string,
    root: string,
    mode: ProtectionMode,
    onDrift: () => Promise<void>
  ): Promise<void> {
    this.fileProtection?.setSyncing(true);
    try {
      await writeManagedFile(
        filePath,
        content,
        mode === "writable" ? ENV_FILE_MODES.writable : ENV_FILE_MODES.readonly,
        { mode, projectId, root }
      );
      this.clipboardGuard?.protectFile(filePath, mode);
      this.fileProtection?.watchFile(filePath, onDrift, mode, ENV_FILE_MODES);
    } finally {
      this.fileProtection?.setSyncing(false);
    }
  }

  private buildProjectAccess(
    projectId: string,
    variables: EnvironmentVariable[]
  ): RoleAccess {
    const meta = this.api.getAccessMeta(projectId);
    const projectRole = this.api.getProjectRole(projectId);
    const role = normalizeOrgRole(
      meta?.unifiedRole ?? this.api.getUserRole(projectId)
    );
    return {
      role,
      assigned:
        role === "owner" || (meta?.assigned ?? projectRole !== undefined),
      environmentScope: meta?.environmentScope ?? null,
      hasWriteAccess:
        meta?.hasWriteAccess ?? variables.some((v) => v.access === "write"),
    };
  }

  private resolveProtectionMode(
    projectId: string,
    variables: EnvironmentVariable[]
  ): ProtectionMode {
    return fileProtectionMode(
      this.buildProjectAccess(projectId, variables),
      this.api.getAccessMeta(projectId)?.capabilities
    );
  }

  canReveal(projectId: string): boolean {
    return (
      this.api.getAccessMeta(projectId)?.capabilities?.[
        "project.secrets.reveal"
      ] === true
    );
  }

  async listRevealableFiles(): Promise<string[]> {
    const active = await this.storage.getActiveProjectsMetadata();
    const revealable = new Set(
      active.map((p) => p.projectId).filter((id) => this.canReveal(id))
    );
    return (await readManifest(getManifestPath()))
      .filter(
        ({ projectIds }) =>
          projectIds?.length && projectIds.every((id) => revealable.has(id))
      )
      .map((entry) => entry.path);
  }

  setConnectionState(state: SyncConnectionState): void {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this._onConnectionStateChanged.fire(state);
  }

  getConnectionState(): SyncConnectionState {
    return this.connectionState;
  }

  private async deleteEnvFile(project: LinkedProject): Promise<void> {
    const envFilePath = path.resolve(project.workspacePath, project.targetFile);
    const normalizedWorkspace = path.resolve(project.workspacePath);

    if (
      !envFilePath.startsWith(normalizedWorkspace + path.sep) &&
      envFilePath !== normalizedWorkspace
    ) {
      return;
    }

    if (this.fileProtection) {
      this.fileProtection.unwatchFile(envFilePath);
    }
    if (this.clipboardGuard) {
      this.clipboardGuard.unprotectFile(envFilePath);
    }

    try {
      await fs.access(envFilePath);
      await fs.chmod(envFilePath, ENV_FILE_MODES.writable);
      await fs.unlink(envFilePath);
    } catch {}
    await forgetManagedFile(envFilePath);
  }

  async linkProject(
    projectId: string,
    projectName: string,
    organizationId: string,
    organizationName: string,
    accessToken: string,
    expiresAt: number
  ): Promise<LinkedProject | null> {
    const workspacePath = this.getCurrentWorkspacePath();
    if (!workspacePath) {
      vscode.window.showWarningMessage("No workspace folder open");
      return null;
    }

    const linkedProject: LinkedProject = {
      projectId,
      projectName,
      organizationId,
      organizationName,
      accessToken,
      expiresAt,
      environment: getEnvironment(),
      targetFile: getTargetFile(),
      lastSyncedAt: null,
      workspacePath,
    };

    await this.storage.addLinkedProject(linkedProject);

    await this.syncProject(linkedProject);

    return linkedProject;
  }

  async unlinkProject(projectId: string): Promise<void> {
    const workspacePath = this.getCurrentWorkspacePath();
    if (!workspacePath) {
      return;
    }

    const linkedProject =
      await this.storage.getLinkedProjectForWorkspace(workspacePath);
    if (linkedProject && linkedProject.projectId === projectId) {
      if (shouldPreventCopyOnRevoke()) {
        await this.deleteEnvFile(linkedProject);
      }

      await this.storage.removeLinkedProject(projectId, workspacePath);
    }
  }

  private getCurrentWorkspacePath(): string | null {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return null;
    }
    return folders[0].uri.fsPath;
  }

  async getLinkedProject(): Promise<LinkedProject | null> {
    const workspacePath = this.getCurrentWorkspacePath();
    if (!workspacePath) {
      return null;
    }
    return this.storage.getLinkedProjectForWorkspace(workspacePath);
  }

  async checkForConflicts(
    directoryPath: string,
    targetFile: string,
    environments: string[]
  ): Promise<ConflictCheckResult> {
    const platformPath = toPlatformPath(directoryPath);
    const filenames = new Set(
      envFileNamesFor({ environments, targetFile }).values()
    );

    let existingFile: string | undefined;
    const keys = new Set<string>();

    for (const filename of filenames) {
      const envFilePath = path.resolve(platformPath, filename);
      const content = await fs.readFile(envFilePath, "utf-8").catch(() => "");
      if (!content.trim()) continue;
      existingFile ??= envFilePath;
      for (const key of this.parseEnvFile(content).keys()) keys.add(key);
    }

    if (existingFile === undefined) {
      return { hasConflict: false };
    }

    return {
      hasConflict: true,
      existingFile,
      existingVariableCount: keys.size,
      existingKeys: [...keys],
    };
  }

  async backupEnvFile(
    projectId: string,
    directoryPath: string,
    targetFile: string,
    environments: string[]
  ): Promise<string[]> {
    const platformPath = toPlatformPath(directoryPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filenames = new Set(
      envFileNamesFor({ environments, targetFile }).values()
    );

    const backups: string[] = [];
    for (const filename of filenames) {
      const envFilePath = path.resolve(platformPath, filename);
      let existingContent: string;
      try {
        existingContent = await fs.readFile(envFilePath, "utf-8");
      } catch {
        continue;
      }
      const backupPath = `${envFilePath}.backup-${timestamp}`;
      await fs.copyFile(envFilePath, backupPath);
      if (existingContent.startsWith(ENV_FILE_MARKER)) {
        await recordManagedFile(backupPath, existingContent, undefined, {
          projectId,
          root: directoryPath,
        });
      }
      backups.push(backupPath);
    }
    return backups;
  }

  private parseEnvFile(content: string): Map<string, string> {
    const vars = new Map<string, string>();
    const lines = content.split("\n");

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) {
        const eqIndex = trimmed.indexOf("=");
        if (eqIndex > 0) {
          const key = trimmed.substring(0, eqIndex);
          let value = trimmed.substring(eqIndex + 1);

          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1);
          }

          vars.set(key, value);
        }
      }
    }

    return vars;
  }

  async syncDirectory(
    project: LinkedProjectV2,
    directory: LinkedDirectory
  ): Promise<SyncResult> {
    return this.syncFlight.run(
      `sync:${project.projectId}:${pathKey(directory.directoryPath)}`,
      async () => {
        const result = await this.doSyncDirectory(project, directory);
        if (!result) {
          return {
            success: false,
            variablesCount: 0,
            targetFile: directory.targetFile,
            error: "Directory is no longer linked",
          };
        }
        this._onSyncComplete.fire(result);
        return result;
      }
    );
  }

  private async doSyncDirectory(
    project: LinkedProjectV2,
    directory: LinkedDirectory
  ): Promise<SyncResult | undefined> {
    const envToFile = envFileNamesFor(directory);
    const envs = Array.from(envToFile.keys());
    const derivedFiles = Array.from(envToFile.values());
    const startedAt = performance.now();

    try {
      const varsByEnv = await Promise.all(
        envs.map((env) => this.api.getVariables(project.projectId, env))
      );

      const linked = await this.storage.getLinkedProjectV2(project.projectId);
      if (
        !linked?.directories.some((d) =>
          pathsEqual(d.directoryPath, directory.directoryPath)
        )
      ) {
        return undefined;
      }

      this.writtenDirectories.add(
        path.resolve(toPlatformPath(directory.directoryPath))
      );
      const writeResults = await Promise.allSettled(
        envs.map((env, i) =>
          this.writeEnvFileToDirectory(
            directory,
            envToFile.get(env) as string,
            project.projectName,
            env,
            varsByEnv[i],
            project.projectId
          )
        )
      );

      await this.syncSecretFiles(
        project.projectId,
        directory.environments,
        directory.directoryPath
      );

      await this.cleanupStaleMergedFile(
        project.projectId,
        directory,
        envToFile
      );

      const totalVars = varsByEnv.reduce((n, vars) => n + vars.length, 0);
      const failures = writeResults.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );

      if (failures.length > 0) {
        return {
          success: false,
          variablesCount: totalVars,
          targetFile: derivedFiles.join(", "),
          error: failures
            .map((f) =>
              f.reason instanceof Error ? f.reason.message : String(f.reason)
            )
            .join("; "),
        };
      }

      this.lastSyncStartedAt.set(
        this.hashKey(project.projectId, directory.directoryPath),
        startedAt
      );
      await this.storage.updateDirectorySyncTime(
        project.projectId,
        directory.directoryPath
      );

      await this.persistUnsyncFlag(project.projectId);

      return {
        success: true,
        variablesCount: totalVars,
        targetFile: derivedFiles.join(", "),
      };
    } catch (error) {
      return {
        success: false,
        variablesCount: 0,
        targetFile: derivedFiles.join(", "),
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  private async cleanupStaleMergedFile(
    projectId: string,
    directory: LinkedDirectory,
    envToFile: Map<string, string>
  ): Promise<void> {
    if (directory.environments.length <= 1) return;

    const derived = new Set(envToFile.values());
    if (derived.has(directory.targetFile)) return;

    await this.unlinkDirFile(
      projectId,
      directory.directoryPath,
      directory.targetFile
    );
  }

  async syncAllDirectories(project: LinkedProjectV2): Promise<SyncResult[]> {
    return Promise.all(
      project.directories.map((directory) =>
        this.syncDirectory(project, directory)
      )
    );
  }

  private async writeEnvFileToDirectory(
    { directoryPath, keepLocal }: LinkedDirectory,
    targetFile: string,
    projectName: string,
    environment: string,
    variables: EnvironmentVariable[],
    projectId: string
  ): Promise<void> {
    assertTrustedWorkspace();
    const platformPath = toPlatformPath(directoryPath);
    const envFilePath = path.resolve(platformPath, targetFile);
    if (!isPathInside(envFilePath, platformPath)) {
      throw new Error("Target file path must be within directory");
    }
    await this.writeManagedEnvFile(
      envFilePath,
      renderEnvFile({
        projectName,
        environment,
        variables,
        local: keepLocal ? await readLocalVariables(envFilePath) : null,
        expandsDollar: await expandsDollarSigns(platformPath),
      }),
      projectId,
      directoryPath,
      this.resolveProtectionMode(projectId, variables),
      async () => {
        const project = await this.storage.getLinkedProjectV2(projectId);
        const dir = project?.directories.find((d) =>
          pathsEqual(d.directoryPath, directoryPath)
        );
        if (project && dir) await this.syncDirectory(project, dir);
      }
    );
  }

  async cleanupAllDirectories(
    project: Pick<LinkedProjectInfo, "projectId" | "accountId" | "directories">
  ): Promise<ReleaseResult> {
    await this.storage.removeLinkedProjectV2(
      project.projectId,
      project.accountId
    );
    this.forgetSyncedState(project.projectId);
    await this.syncFlight.wait(`sync:${project.projectId}:`);
    return this.releaseDirectories(project, project.directories);
  }

  async removeAccountFiles(accountId?: string): Promise<ReleaseResult> {
    const total: ReleaseResult = { deleted: 0, spared: 0, failed: [] };
    for (const project of this.storage.getLinkedProjectsMetadataV2()) {
      if (accountId !== undefined && !isOwnedBy(project, accountId)) continue;
      await this.syncFlight.wait(`sync:${project.projectId}:`);
      const result = await this.releaseDirectories(
        project,
        project.directories
      );
      total.deleted += result.deleted;
      total.spared += result.spared;
      total.failed.push(...result.failed);
    }
    return total;
  }

  private async releaseDirectories(
    {
      projectId,
      accountId,
    }: Pick<LinkedProjectInfo, "projectId" | "accountId">,
    directories: LinkedDirectory[]
  ): Promise<ReleaseResult> {
    const signedIn = new Set(
      (await this.storage.listAccounts()).map((account) => account.user.id)
    );
    const remaining = this.storage
      .getLinkedProjectsMetadataV2()
      .filter((p) => p.projectId === projectId)
      .flatMap((p) =>
        p.accountId === accountId
          ? p.directories.filter(
              (other) =>
                !directories.some((directory) =>
                  pathsEqual(directory.directoryPath, other.directoryPath)
                )
            )
          : p.accountId !== undefined && signedIn.has(p.accountId)
            ? p.directories
            : []
      );

    const result = await releaseProjectFiles(
      projectId,
      (entry) =>
        directories.some(
          (directory) =>
            isFileOf(directory, entry, projectId) &&
            !remaining.some((other) => isHeldBy(other, directory, entry))
        ),
      (filePath) => {
        this.fileProtection?.unwatchFile(filePath);
        this.clipboardGuard?.unprotectFile(filePath);
      }
    );

    for (const directory of directories) {
      const derived = new Set(envFileNamesFor(directory).values());
      const targetPath = path.resolve(
        toPlatformPath(directory.directoryPath),
        directory.targetFile
      );
      if (
        !derived.has(directory.targetFile) &&
        !remaining.some((other) => isEnvFileOf(other, targetPath))
      ) {
        await this.unlinkDirFile(
          projectId,
          directory.directoryPath,
          directory.targetFile
        );
      }
    }
    return result;
  }

  private async unlinkDirFile(
    projectId: string,
    directoryPath: string,
    filename: string
  ): Promise<void> {
    const platformPath = toPlatformPath(directoryPath);
    const filePath = path.resolve(platformPath, filename);
    const normalizedDir = path.resolve(platformPath);

    if (
      !filePath.startsWith(normalizedDir + path.sep) &&
      filePath !== normalizedDir
    ) {
      return;
    }

    const owners = (await readManifest(getManifestPath())).find((entry) =>
      pathsEqual(entry.path, filePath)
    )?.projectIds;
    if (owners && !owners.includes(projectId)) return;

    let content: string;
    try {
      content = await fs.readFile(filePath, "utf-8");
    } catch {
      return;
    }
    if (!content.startsWith(ENV_FILE_MARKER)) {
      console.warn(
        `[Sync] Leaving ${filePath} untouched, no Envpilot header, looks user-authored`
      );
      return;
    }

    this.fileProtection?.unwatchFile(filePath);
    this.clipboardGuard?.unprotectFile(filePath);

    try {
      await fs.access(filePath);
      await fs.chmod(filePath, ENV_FILE_MODES.writable);
      await fs.unlink(filePath);
    } catch {}
    await forgetManagedFile(filePath);
  }

  async linkProjectWithDirectory(
    projectId: string,
    projectName: string,
    organizationId: string,
    organizationName: string,
    accessToken: string,
    expiresAt: number,
    options: LinkDirectoryOptions
  ): Promise<LinkedProjectV2 | null> {
    assertTrustedWorkspace();
    if (options.conflictStrategy === "skip") return null;
    const directory: LinkedDirectory = {
      directoryPath: normalizePath(options.directoryPath),
      targetFile: options.targetFile || getTargetFile(),
      environments: options.environments || [getEnvironment()],
      displayName: options.displayName,
      keepLocal: options.conflictStrategy === "merge" || undefined,
      lastSyncedAt: null,
      createdAt: Date.now(),
    };

    if (options.conflictStrategy === "backup") {
      const conflict = await this.checkForConflicts(
        options.directoryPath,
        directory.targetFile,
        directory.environments
      );
      if (conflict.hasConflict) {
        await this.backupEnvFile(
          projectId,
          options.directoryPath,
          directory.targetFile,
          directory.environments
        );
      }
    }

    await this.storage.addLinkedProjectV2(
      projectId,
      projectName,
      organizationId,
      organizationName,
      accessToken,
      expiresAt,
      directory,
      getEnvironment()
    );

    const project = await this.storage.getLinkedProjectV2(projectId);
    if (!project) {
      return null;
    }

    await this.syncDirectory(project, directory);

    return project;
  }

  async addDirectoryToProject(
    project: LinkedProjectV2,
    options: LinkDirectoryOptions
  ): Promise<void> {
    assertTrustedWorkspace();
    if (options.conflictStrategy === "skip") return;
    const directory: LinkedDirectory = {
      directoryPath: normalizePath(options.directoryPath),
      targetFile: options.targetFile || getTargetFile(),
      environments: options.environments || [getEnvironment()],
      displayName: options.displayName,
      keepLocal: options.conflictStrategy === "merge" || undefined,
      lastSyncedAt: null,
      createdAt: Date.now(),
    };

    if (options.conflictStrategy === "backup") {
      const conflict = await this.checkForConflicts(
        options.directoryPath,
        directory.targetFile,
        directory.environments
      );
      if (conflict.hasConflict) {
        await this.backupEnvFile(
          project.projectId,
          options.directoryPath,
          directory.targetFile,
          directory.environments
        );
      }
    }

    await this.storage.addDirectoryToProject(project.projectId, directory);

    const updatedProject = await this.storage.getLinkedProjectV2(
      project.projectId
    );
    if (!updatedProject) {
      return;
    }

    await this.syncDirectory(updatedProject, directory);
  }

  async removeDirectoryFromProject(
    projectId: string,
    directoryPath: string
  ): Promise<void> {
    const project = await this.storage.getLinkedProjectV2(projectId);
    const directory = project?.directories.find((d) =>
      pathsEqual(d.directoryPath, directoryPath)
    );

    await this.storage.removeDirectoryFromProject(projectId, directoryPath);
    this.forgetSyncedState(projectId, directoryPath);
    await this.syncFlight.wait(`sync:${projectId}:${pathKey(directoryPath)}`);

    if (project && directory && shouldPreventCopyOnRevoke()) {
      await this.releaseDirectories(project, [directory]);
    }
  }

  async getLinkedProjectV2ForWorkspace(): Promise<LinkedProjectV2 | null> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return null;
    }
    const projects = await this.storage.getLinkedProjectsV2();
    return (
      projects.find((p) =>
        p.directories.some((d) =>
          folders.some((f) => isPathInside(d.directoryPath, f.uri.fsPath))
        )
      ) ?? null
    );
  }

  async getAllLinkedProjectsV2(): Promise<LinkedProjectV2[]> {
    return this.storage.getLinkedProjectsV2();
  }

  private async persistUnsyncFlag(projectId: string): Promise<void> {
    try {
      const meta = this.api.getAccessMeta(projectId);
      if (meta?.autoUnsyncOnClose === undefined) return;
      await this.storage.setProjectUnsyncFlag(
        projectId,
        meta.autoUnsyncOnClose
      );
    } catch {}
  }

  dispose(): void {
    this.stopPeriodicSync();
    this._onSyncComplete.dispose();
    this._onPermissionRevoked.dispose();
    this._onConnectionStateChanged.dispose();
  }
}
