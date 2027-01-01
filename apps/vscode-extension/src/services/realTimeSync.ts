import * as vscode from "vscode";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import { SyncService } from "./sync";
import { isOwnedBy, type StorageService } from "../utils/storage";
import {
  ConvexService,
  type CallerProjectAccess,
  type RevocationEvent,
} from "./convex";
import type { TokenManager } from "./tokenManager";
import {
  retryPendingRemovals,
  type ReleaseResult,
} from "../utils/managedFiles";
import { getConvexUrl } from "../utils/config";
import { captureError } from "../utils/sentry";
import type { AuthSession, LinkedProjectInfo } from "../types";

const RENEW_INTERVAL_MS = 12 * 60 * 60 * 1000;
const LINK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

function projectsOnDevice(
  records: CallerProjectAccess[],
  deviceId: string
): Set<string> {
  return new Set(
    records
      .filter((r) => r.deviceId === undefined || r.deviceId === deviceId)
      .map((r) => r.projectId)
  );
}

async function withTimeout<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Request timed out")),
      REQUEST_TIMEOUT_MS
    );
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

export class RealTimeSyncService {
  private convexService: ConvexService | null = null;
  private syncService: SyncService;
  private storage: StorageService;
  private tokens: Pick<
    TokenManager,
    "getFreshToken" | "getFreshTokenForAccount"
  >;
  private getDeviceId: () => Promise<string>;
  private renewedAt = new Map<string, number>();
  private recheckNeeded = false;
  private revocationSubId: string | null = null;
  private accessSubId: string | null = null;
  private isRunning = false;
  private revocationQueue: Promise<void> = Promise.resolve();
  private refreshSubscriptionsQueue: Promise<void> = Promise.resolve();
  private desiredRunning = false;
  private reconnecting = false;
  private reconnectTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly RECONNECT_CHECK_INTERVAL_MS = 3 * 60 * 1000;

  private _onRevocationDetected = new vscode.EventEmitter<{
    project: LinkedProjectInfo;
    reason: string;
  }>();

  readonly onRevocationDetected = this._onRevocationDetected.event;

  constructor(
    syncService: SyncService,
    storage: StorageService,
    tokens: Pick<TokenManager, "getFreshToken" | "getFreshTokenForAccount">,
    getDeviceId: () => Promise<string>
  ) {
    this.syncService = syncService;
    this.storage = storage;
    this.tokens = tokens;
    this.getDeviceId = getDeviceId;
  }

  setConvexService(convexService: ConvexService): void {
    this.convexService = convexService;
  }

  async startRealTimeSync(): Promise<void> {
    this.desiredRunning = true;
    this.startReconnectTimer();

    if (this.isRunning || !this.convexService) {
      if (!this.convexService) {
        this.syncService.setConnectionState("disconnected");
      }
      return;
    }

    console.log("[RealTimeSync] Starting WebSocket subscriptions");
    this.isRunning = true;
    await this.renewLinks();
    if (!this.isRunning) return;
    await this.setupSubscriptions().catch((error: unknown) => {
      this.isRunning = false;
      this.teardownSubscriptions();
      throw error;
    });
    this.syncService.setConnectionState("connected");
    await this.checkInactiveLinks();
  }

  stopRealTimeSync(): void {
    console.log("[RealTimeSync] Stopping WebSocket subscriptions");
    this.desiredRunning = false;
    this.isRunning = false;
    this.teardownSubscriptions();
    this.stopReconnectTimer();
    this.syncService.setConnectionState("disconnected");
  }

  pause(): void {
    if (!this.isRunning && !this.reconnectTimer) return;
    console.log("[RealTimeSync] Pausing WebSocket subscriptions (idle)");
    this.isRunning = false;
    this.teardownSubscriptions();
    this.stopReconnectTimer();
    this.syncService.setConnectionState("disconnected");
  }

  async resume(): Promise<void> {
    if (this.isRunning) return;
    await this.startRealTimeSync();
  }

  private startReconnectTimer(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setInterval(() => {
      void this.checkConnectionAndReconnect();
    }, RealTimeSyncService.RECONNECT_CHECK_INTERVAL_MS);
    this.reconnectTimer.unref?.();
  }

  private stopReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async checkConnectionAndReconnect(): Promise<void> {
    if (!this.desiredRunning || this.reconnecting) return;
    void retryPendingRemovals().catch(captureError);
    void this.renewLinks();
    void this.checkInactiveLinks().catch(captureError);
    if (
      this.convexService &&
      this.isRunning &&
      this.convexService.isAuthenticated
    )
      return;

    this.reconnecting = true;
    this.syncService.setConnectionState("reconnecting");
    try {
      if (!this.convexService) {
        const convexUrl = getConvexUrl();
        if (!convexUrl) {
          this.syncService.setConnectionState("disconnected");
          return;
        }
        const convexService = new ConvexService(
          convexUrl,
          this.tokens.getFreshToken
        );
        this.setConvexService(convexService);
        this.syncService.setConvexService(convexService);
      } else if (!this.convexService.isAuthenticated) {
        this.convexService.reauthenticate();
      }

      this.isRunning = false;
      this.teardownSubscriptions();
      await this.startRealTimeSync();
      this.syncService.startPeriodicSync();
    } catch (error) {
      captureError(error, { phase: "realtime-reconnect" });
      console.error("[RealTimeSync] Reconnect attempt failed:", error);
      this.syncService.setConnectionState("disconnected");
    } finally {
      this.reconnecting = false;
    }
  }

  private async setupSubscriptions(): Promise<void> {
    if (!this.convexService) return;

    const linkedProjects = await this.storage.getLinkedProjectsV2();
    if (linkedProjects.length === 0) return;
    const deviceId = await this.getDeviceId();
    if (!this.isRunning) return;
    this.teardownSubscriptions();

    this.revocationSubId = this.convexService.subscribeToRevocations(
      deviceId,
      (events) =>
        this.enqueueRevocationWork(() => this.handleRevocationEvents(events))
    );

    this.accessSubId = this.convexService.subscribeToProjectAccess((records) =>
      this.enqueueRevocationWork(() =>
        this.handleProjectAccessUpdate(records, deviceId)
      )
    );
  }

  private enqueueRevocationWork(task: () => Promise<void>): void {
    this.revocationQueue = this.revocationQueue.then(task).catch((error) => {
      captureError(error, { phase: "revocation-queue" });
    });
  }

  private teardownSubscriptions(): void {
    if (!this.convexService) return;

    if (this.revocationSubId) {
      this.convexService.unsubscribe(this.revocationSubId);
      this.revocationSubId = null;
    }

    if (this.accessSubId) {
      this.convexService.unsubscribe(this.accessSubId);
      this.accessSubId = null;
    }
  }

  async refreshSubscriptions(): Promise<void> {
    const task = this.refreshSubscriptionsQueue.then(() =>
      this.doRefreshSubscriptions()
    );
    this.refreshSubscriptionsQueue = task.catch(() => {});
    return task;
  }

  private async doRefreshSubscriptions(): Promise<void> {
    if (!this.isRunning) return;
    this.teardownSubscriptions();
    await this.setupSubscriptions();
  }

  private async handleRevocationEvents(
    events: RevocationEvent[]
  ): Promise<void> {
    const linkedProjects = await this.storage.getLinkedProjectsV2();
    const session = await this.storage.getAuthSession();
    const access = session ? await this.fetchAccess(session) : null;
    if (!access) {
      this.recheckNeeded = true;
      return;
    }
    console.log(`[RealTimeSync] Detected ${events.length} revocation event(s)`);

    const eventIds = events.map((e) => e.eventId);

    const seen = new Set<string>();
    const deduped = events.filter((e) => {
      if (seen.has(e.projectId)) return false;
      seen.add(e.projectId);
      return true;
    });

    for (const event of deduped) {
      const project = linkedProjects.find(
        (p) => p.projectId === event.projectId
      );

      if (!project) {
        console.warn("[RealTimeSync] Revocation event for unknown project");
        continue;
      }
      if (access.has(event.projectId)) continue;

      await this.revokeProject(project, event.reason);
    }

    if (eventIds.length > 0 && this.convexService) {
      await this.acknowledgeWithRetry(this.convexService, eventIds, 3);
    }

    await this.refreshSubscriptions();
  }

  private async handleProjectAccessUpdate(
    records: CallerProjectAccess[],
    deviceId: string
  ): Promise<void> {
    const active = projectsOnDevice(records, deviceId);
    const links = await this.storage.getActiveProjectsMetadata();
    const settled = links.every(
      (link) => link.accountId && active.has(link.projectId)
    );
    if (!settled) await this.reconcileAccess();
  }

  private async checkInactiveLinks(): Promise<void> {
    const links = this.storage.getLinkedProjectsMetadataV2();
    if (links.length === 0) return;
    const activeAccountId = await this.storage.getActiveAccountId();
    if (
      this.recheckNeeded ||
      links.some((link) => link.accountId !== activeAccountId)
    ) {
      this.enqueueRevocationWork(() => this.reconcileAccess());
    }
  }

  private async reconcileAccess(): Promise<void> {
    const links = this.storage.getLinkedProjectsMetadataV2();
    const accounts = await this.storage.listAccounts();
    const access = new Map(
      await Promise.all(
        accounts.map(
          async (session) =>
            [session.user.id, await this.fetchAccess(session)] as const
        )
      )
    );
    const everyAccountAnswered =
      access.size > 0 && [...access.values()].every((ids) => ids !== null);
    this.recheckNeeded = !everyAccountAnswered;

    let revoked = false;
    for (const link of links) {
      const holder = link.accountId
        ? access.get(link.accountId)?.has(link.projectId) && link.accountId
        : [...access].find(([, ids]) => ids?.has(link.projectId))?.[0];
      if (holder) {
        if (!link.accountId) {
          await this.storage.claimProject(link.projectId, holder);
        }
        continue;
      }
      const isCertain = link.accountId
        ? Boolean(access.get(link.accountId))
        : everyAccountAnswered;
      if (!isCertain) continue;

      await this.revokeProject(link, "Access expired or revoked");
      revoked = true;
    }
    if (revoked) await this.refreshSubscriptions();
  }

  private async revokeProject(
    project: LinkedProjectInfo,
    reason: string
  ): Promise<void> {
    this._onRevocationDetected.fire({ project, reason });
    await Promise.race([
      this.triggerRevocationCleanup(project, reason),
      new Promise<void>((_, reject) =>
        setTimeout(
          () => reject(new Error("Revocation cleanup timed out")),
          30000
        )
      ),
    ]).catch((err) => {
      captureError(err, { phase: "revocation-cleanup-race" });
      console.error("[RealTimeSync] Cleanup error:", err);
    });
  }

  private async clientFor(
    session: AuthSession
  ): Promise<ConvexHttpClient | null> {
    const url = getConvexUrl();
    if (!url) return null;
    const token = await this.tokens.getFreshTokenForAccount(session);
    if (!token) return null;
    const client = new ConvexHttpClient(url);
    client.setAuth(token);
    return client;
  }

  private async fetchAccess(session: AuthSession): Promise<Set<string> | null> {
    try {
      const client = await this.clientFor(session);
      if (!client) return null;
      const records: CallerProjectAccess[] = await withTimeout(
        client.query(anyApi.features.users.projectAccess.listForCaller, {})
      );
      return projectsOnDevice(records, await this.getDeviceId());
    } catch (err) {
      captureError(err, { phase: "access-recheck" });
      return null;
    }
  }

  private async renewLinks(): Promise<void> {
    const links = this.storage.getLinkedProjectsMetadataV2();
    for (const session of await this.storage.listAccounts()) {
      const accountId = session.user.id;
      await this.finishUnlinks(session);
      const projectIds = links
        .filter((link) => isOwnedBy(link, accountId))
        .map((link) => link.projectId);
      const last = this.renewedAt.get(accountId) ?? 0;
      if (projectIds.length === 0 || Date.now() - last < RENEW_INTERVAL_MS) {
        continue;
      }
      try {
        const client = await this.clientFor(session);
        if (!client) continue;
        await withTimeout(
          client.mutation(anyApi.features.users.projectAccess.renewForCaller, {
            deviceId: await this.getDeviceId(),
            projectIds,
          })
        );
        this.renewedAt.set(accountId, Date.now());
      } catch (err) {
        captureError(err, { phase: "link-renewal" });
      }
    }
  }

  private async finishUnlinks(session: AuthSession): Promise<void> {
    const accountId = session.user.id;
    for (const unlink of this.storage.getPendingUnlinks()) {
      if (unlink.accountId !== accountId) continue;
      const isOver = Date.now() - unlink.requestedAt > LINK_LIFETIME_MS;
      const isLinkedAgain = this.storage
        .getLinkedProjectsMetadataV2()
        .some(
          (link) =>
            link.projectId === unlink.projectId && isOwnedBy(link, accountId)
        );
      try {
        if (!isOver && !isLinkedAgain) {
          const client = await this.clientFor(session);
          if (!client) return;
          await withTimeout(
            client.mutation(
              anyApi.features.users.projectAccess.unlinkExtension,
              {
                projectId: unlink.projectId,
                deviceId: await this.getDeviceId(),
              }
            )
          );
        }
        await this.storage.setPendingUnlinks(
          this.storage
            .getPendingUnlinks()
            .filter(
              (other) =>
                other.projectId !== unlink.projectId ||
                other.accountId !== accountId
            )
        );
      } catch (err) {
        captureError(err, { phase: "unlink-retry" });
      }
    }
  }

  private async acknowledgeWithRetry(
    convexService: ConvexService,
    eventIds: string[],
    maxAttempts: number
  ): Promise<void> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await convexService.acknowledgeRevocations(eventIds);
        return;
      } catch (error) {
        console.debug(
          `[RealTimeSync] Acknowledge attempt ${attempt}/${maxAttempts} failed:`,
          error
        );
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }
    }
  }

  private async triggerRevocationCleanup(
    project: LinkedProjectInfo,
    reason: string
  ): Promise<void> {
    let result: ReleaseResult;
    try {
      result = await this.syncService.cleanupAllDirectories(project);
    } catch (error) {
      console.error(
        "[RealTimeSync] Failed to cleanup files after revocation:",
        error
      );
      vscode.window.showErrorMessage(
        `Access revoked for "${project.projectName}" but file cleanup failed. Please manually remove any .env files.`
      );
      return;
    }

    if (result.failed.length > 0) {
      vscode.window.showErrorMessage(
        `Access revoked for "${project.projectName}": ${reason}. ${result.failed.length} synced file(s) could not be deleted and still hold secrets: ${result.failed.join(", ")}. Envpilot will keep trying. Please delete them yourself if you can.`
      );
      return;
    }

    const removed =
      result.spared > 0
        ? `Synced files were removed, except ${result.spared} you edited locally.`
        : "All synced .env files have been removed.";
    vscode.window.showWarningMessage(
      `Access revoked for "${project.projectName}": ${reason}. ${removed}`,
      "OK"
    );
  }

  dispose(): void {
    this.stopRealTimeSync();
    void this.convexService?.dispose();
    this._onRevocationDetected.dispose();
  }
}
