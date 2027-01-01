import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("vscode", () => ({
  window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn() },
  EventEmitter: class {
    event = () => {};
    fire() {}
    dispose() {}
  },
}));

vi.mock("../utils/config", () => ({
  getConvexUrl: () => "https://test.convex.cloud",
}));

const server = vi.hoisted(() => ({
  mutations: new Array<Record<string, unknown>>(),
  access: {} as Record<string, CallerProjectAccess[]>,
}));
vi.mock("convex/browser", () => ({
  ConvexClient: class {},
  ConvexHttpClient: class {
    private token = "";
    setAuth(token: string) {
      this.token = token;
    }
    async mutation(_: unknown, args: Record<string, unknown>) {
      server.mutations.push({ account: this.token, ...args });
      if (!server.access[this.token]) throw new Error("offline");
      return { renewed: 0 };
    }
    async query() {
      const records = server.access[this.token];
      if (!records) throw new Error("offline");
      return records;
    }
  },
}));

import * as vscode from "vscode";
import { RealTimeSyncService } from "./realTimeSync";
import type { SyncService } from "./sync";
import type { PendingUnlink, StorageService } from "../utils/storage";
import type {
  CallerProjectAccess,
  ConvexService,
  RevocationEvent,
} from "./convex";
import type { AuthSession, LinkedProjectV2 } from "../types";

function project(projectId: string, accountId?: string): LinkedProjectV2 {
  return {
    accountId,
    projectId,
    projectName: projectId,
    organizationId: "o1",
    organizationName: "Org",
    accessToken: "token",
    expiresAt: 0,
    directories: [],
    defaultEnvironment: "development",
    createdAt: 0,
    updatedAt: 0,
  };
}

function revoked(eventId: string, projectId: string): RevocationEvent {
  return {
    accessToken: "token",
    eventId,
    projectId,
    userId: "u1",
    reason: "revoked",
    revokedAt: 0,
  };
}

function setup(
  getLinkedProjectsV2: () => Promise<LinkedProjectV2[]>,
  accountIds = ["u1"]
) {
  const onRevocation: Array<(events: RevocationEvent[]) => void> = [];
  const onAccess: Array<(records: CallerProjectAccess[]) => void> = [];
  let authenticated = true;
  const convex = {
    get isAuthenticated() {
      return authenticated;
    },
    reauthenticate: vi.fn(),
    subscribeToRevocations: vi.fn(
      (_: string, callback: (events: RevocationEvent[]) => void) => {
        onRevocation.push(callback);
        return `revocations-${onRevocation.length}`;
      }
    ),
    subscribeToProjectAccess: vi.fn(
      (callback: (records: CallerProjectAccess[]) => void) => {
        onAccess.push(callback);
        return `access-${onAccess.length}`;
      }
    ),
    unsubscribe: vi.fn(),
    acknowledgeRevocations: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  };
  const cleanupAllDirectories = vi.fn(async (_: LinkedProjectV2) => ({
    deleted: 0,
    spared: 1,
    failed: [] as string[],
  }));
  const sync = {
    setConnectionState: vi.fn(),
    refreshSubscriptions: vi.fn(async () => {}),
    cleanupAllDirectories,
  } as unknown as SyncService;
  let links: LinkedProjectV2[] = [];
  const load = async () => (links = await getLinkedProjectsV2());
  const sessions = accountIds.map((id) => ({ user: { id } }) as AuthSession);
  const claimProject = vi.fn(async () => {});
  let pendingUnlinks: PendingUnlink[] = [];
  const storage = {
    getLinkedProjectsV2: load,
    getActiveProjectsMetadata: load,
    getLinkedProjectsMetadataV2: () => links,
    getAuthSession: async () => sessions[0],
    getActiveAccountId: async () => accountIds[0],
    listAccounts: async () => sessions,
    claimProject,
    getPendingUnlinks: () => pendingUnlinks,
    removePendingUnlink: async (unlink: PendingUnlink) => {
      pendingUnlinks = pendingUnlinks.filter((other) => other !== unlink);
    },
  } as unknown as StorageService;
  const service = new RealTimeSyncService(
    sync,
    storage,
    {
      getFreshToken: async () => accountIds[0],
      getFreshTokenForAccount: async (session) => session.user.id,
    },
    async () => "this-device"
  );
  service.setConvexService(convex as unknown as ConvexService);
  const removed = () =>
    cleanupAllDirectories.mock.calls.map(([link]) => link.projectId);
  return {
    service,
    convex,
    onRevocation,
    onAccess,
    cleanupAllDirectories,
    claimProject,
    unlinkLater: (projectId: string) =>
      pendingUnlinks.push({
        projectId,
        accountId: "u1",
        requestedAt: Date.now(),
      }),
    waiting: () => pendingUnlinks.length,
    removed,
    loseAuth: () => (authenticated = false),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const onDevice = (deviceId: string, ...projectIds: string[]) =>
  projectIds.map(
    (projectId) => ({ projectId, deviceId }) as CallerProjectAccess
  );

beforeEach(() => {
  server.access = { u1: [] };
  server.mutations.length = 0;
});

describe("RealTimeSyncService", () => {
  it("processes a revocation that arrives while another is in progress", async () => {
    const { service, onRevocation, cleanupAllDirectories } = setup(async () => [
      project("a", "u1"),
      project("b", "u1"),
    ]);
    await service.startRealTimeSync();

    const deliver = onRevocation[0];
    deliver([revoked("e1", "a")]);
    deliver([revoked("e2", "b")]);

    await vi.waitFor(() =>
      expect(cleanupAllDirectories).toHaveBeenCalledTimes(2)
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("except 1 you edited locally"),
      "OK"
    );
    service.dispose();
  });

  it("retries subscription setup after a failed start", async () => {
    let calls = 0;
    const { service, convex } = setup(async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return [project("a")];
    });

    await expect(service.startRealTimeSync()).rejects.toThrow("offline");
    await service.startRealTimeSync();

    expect(convex.subscribeToRevocations).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it("keeps another account's project when the active account cannot see it", async () => {
    server.access = {
      u2: onDevice("this-device", "b"),
      u1: onDevice("this-device", "a"),
    };
    const { service, onAccess, removed } = setup(
      async () => [project("a", "u1"), project("b", "u2")],
      ["u2", "u1"]
    );
    await service.startRealTimeSync();
    onAccess[0](server.access.u2);
    await settle();
    expect(removed()).toEqual([]);

    server.access.u1 = [];
    onAccess[0]([]);
    await settle();
    expect(removed()).toEqual(["a"]);
    service.dispose();
  });

  it("removes a project when only another device still has it", async () => {
    server.access.u1 = onDevice("other-device", "a");
    const { service, onAccess, removed } = setup(async () => [
      project("a", "u1"),
    ]);
    await service.startRealTimeSync();
    onAccess[0](server.access.u1);
    await settle();
    expect(removed()).toEqual(["a"]);
    service.dispose();
  });

  it("ignores a stale event while this device still has access", async () => {
    server.access.u1 = onDevice("this-device", "a");
    const { service, convex, onRevocation, removed } = setup(async () => [
      project("a", "u1"),
    ]);
    await service.startRealTimeSync();
    onRevocation[0]([revoked("e1", "a")]);
    await settle();
    expect(removed()).toEqual([]);
    expect(convex.acknowledgeRevocations).toHaveBeenCalledWith(["e1"]);
    service.dispose();
  });

  it("removes nothing when the access check fails", async () => {
    server.access = {};
    const { service, onAccess, removed } = setup(async () => [
      project("a", "u1"),
      project("old"),
    ]);
    await service.startRealTimeSync();
    onAccess[0]([]);
    await settle();
    expect(removed()).toEqual([]);
    service.dispose();
  });

  it("claims an older link for the account that holds it", async () => {
    server.access = { u2: [], u1: onDevice("this-device", "old") };
    const { service, onAccess, claimProject, removed } = setup(
      async () => [project("old")],
      ["u2", "u1"]
    );
    await service.startRealTimeSync();
    onAccess[0]([]);
    await settle();
    expect(claimProject).toHaveBeenCalledWith("old", "u1");
    expect(removed()).toEqual([]);
    service.dispose();
  });

  it("closes old subscriptions when it reconnects", async () => {
    const { service, convex, loseAuth } = setup(async () => [
      project("a", "u1"),
    ]);
    await service.startRealTimeSync();
    loseAuth();
    for (let i = 0; i < 3; i++) await service["checkConnectionAndReconnect"]();
    service.stopRealTimeSync();
    expect(convex.unsubscribe).toHaveBeenCalledTimes(
      convex.subscribeToRevocations.mock.calls.length +
        convex.subscribeToProjectAccess.mock.calls.length
    );
    service.dispose();
  });

  it("keeps one set of subscriptions when stopped and started while starting", async () => {
    const { service, convex } = setup(async () => [project("a", "u1")]);
    const first = service.startRealTimeSync();
    service.stopRealTimeSync();
    await Promise.all([first, service.startRealTimeSync()]);
    const opened =
      convex.subscribeToRevocations.mock.calls.length +
      convex.subscribeToProjectAccess.mock.calls.length;
    expect(opened - convex.unsubscribe.mock.calls.length).toBe(2);
    service.dispose();
  });

  it("leaves an event for later when access cannot be checked", async () => {
    server.access = {};
    const { service, convex, onRevocation, removed } = setup(async () => [
      project("a", "u1"),
    ]);
    await service.startRealTimeSync();
    onRevocation[0]([revoked("e1", "a")]);
    await settle();
    expect(removed()).toEqual([]);
    expect(convex.acknowledgeRevocations).not.toHaveBeenCalled();

    server.access = { u1: [] };
    await service["checkConnectionAndReconnect"]();
    await settle();
    expect(removed()).toEqual(["a"]);
    service.dispose();
  });

  it("tells the server about an unlink it missed, without renewing that link", async () => {
    const { service, unlinkLater, waiting } = setup(async () => [
      project("a", "u1"),
    ]);
    unlinkLater("gone");
    server.access = {};
    await service["renewLinks"]();
    expect(waiting()).toBe(1);

    server.access = { u1: [] };
    server.mutations.length = 0;
    await service.startRealTimeSync();
    await service.refreshSubscriptions();
    await service["renewLinks"]();
    expect(waiting()).toBe(0);
    expect(server.mutations).toEqual([
      { account: "u1", projectId: "gone", deviceId: "this-device" },
      { account: "u1", deviceId: "this-device", projectIds: ["a"] },
    ]);
    service.dispose();
  });
});
