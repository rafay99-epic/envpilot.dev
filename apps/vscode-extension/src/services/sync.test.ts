import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("vscode", () => ({
  workspace: {
    isTrusted: true,
    get workspaceFolders() {
      return [{ uri: { fsPath: openFolder } }];
    },
  },
  window: { showWarningMessage: vi.fn() },
  EventEmitter: class<T> {
    private listeners: Array<(value: T) => void> = [];
    event = (listener: (value: T) => void) => {
      this.listeners.push(listener);
    };
    fire(value: T) {
      for (const listener of this.listeners) listener(value);
    }
    dispose() {}
  },
}));

vi.mock("../utils/config", () => ({
  getEnvironment: () => "development",
  getTargetFile: () => ".env",
  shouldPreventCopyOnRevoke: () => true,
}));

import { SyncService } from "./sync";
import {
  recordManagedFile,
  readManifest,
  getManifestPath,
} from "../utils/managedFiles";
import type { ApiService, SecretFileRow } from "./api";
import type { ConvexService } from "./convex";
import type { StorageService } from "../utils/storage";
import type {
  EnvironmentVariable,
  LinkedDirectory,
  LinkedProjectV2,
} from "../types";

let dir: string;
let openFolder = "/nowhere";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "envpilot-sync-dir-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function variable(key: string, value: string): EnvironmentVariable {
  return {
    _id: key,
    key,
    value,
    description: null,
    environments: ["development"],
    projectId: "p1",
    isSensitive: false,
    version: 1,
  };
}

function setup(options: {
  writable?: boolean;
  getVariables?: () => Promise<EnvironmentVariable[]>;
  listSecretFiles?: () => Promise<SecretFileRow[]>;
}) {
  const directory: LinkedDirectory = {
    directoryPath: dir,
    targetFile: ".env",
    environments: ["development"],
    lastSyncedAt: null,
    createdAt: 0,
  };
  const project: LinkedProjectV2 = {
    projectId: "p1",
    projectName: "Demo",
    organizationId: "o1",
    organizationName: "Org",
    accessToken: "token",
    expiresAt: 0,
    directories: [directory],
    defaultEnvironment: "development",
    createdAt: 0,
    updatedAt: 0,
  };
  let linked: LinkedProjectV2 | null = project;
  const others: LinkedProjectV2[] = [];
  const signedIn: string[] = [];
  const api = {
    getVariables:
      options.getVariables ?? (async () => [variable("API_KEY", "secret")]),
    getAccessMeta: () => ({
      hasWriteAccess: options.writable ?? true,
      capabilities: {},
    }),
    getProjectRole: () => undefined,
    getUserRole: () => "owner",
    listSecretFiles: options.listSecretFiles ?? (async () => []),
    getSecretFileContent: async (id: string) => ({
      name: id,
      path: `${id}.pem`,
      mode: "0600",
      size: 6,
      sha256: "",
      content: Buffer.from("secret").toString("base64"),
    }),
  } as unknown as ApiService;
  const storage = {
    getLinkedProjectV2: async () => linked,
    getLinkedProjectsMetadataV2: () => [...(linked ? [linked] : []), ...others],
    listAccounts: async () => signedIn.map((id) => ({ user: { id } })),
    getActiveProjectsMetadata: async () => (linked ? [linked] : []),
    getLinkedProjectsV2: async () => (linked ? [linked] : []),
    addLinkedProjectV2: vi.fn(async () => {}),
    addDirectoryToProject: vi.fn(async () => {}),
    removeDirectoryFromProject: vi.fn(async () => {
      linked = null;
    }),
    removeLinkedProjectV2: vi.fn(async () => {
      linked = null;
    }),
    updateDirectorySyncTime: async () => {},
    setProjectUnsyncFlag: async () => {},
  };
  const sync = new SyncService(api, storage as unknown as StorageService);
  return {
    sync,
    storage,
    project,
    directory,
    others,
    signedIn,
    envPath: join(dir, ".env"),
  };
}

describe("SyncService", () => {
  it("writes a writable .env as 0600 and a read-only one as 0400", async () => {
    const writable = setup({ writable: true });
    await writable.sync.syncDirectory(writable.project, writable.directory);
    expect((await fs.stat(writable.envPath)).mode & 0o777).toBe(0o600);

    await fs.rm(writable.envPath, { force: true });
    const readonly = setup({ writable: false });
    await readonly.sync.syncDirectory(readonly.project, readonly.directory);
    expect((await fs.stat(readonly.envPath)).mode & 0o777).toBe(0o400);
  });

  it("fires onSyncComplete once per directory sync, realtime path included", async () => {
    const { sync, project, directory } = setup({});
    const results: boolean[] = [];
    sync.onSyncComplete((result) => results.push(result.success));
    await sync.syncDirectory(project, directory);
    await sync.syncAllDirectories(project);
    expect(results).toEqual([true, true]);
  });

  it("revocation waits for an in-flight write, then removes what it wrote", async () => {
    let reached: () => void = () => {};
    const atSecretFiles = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release: (files: SecretFileRow[]) => void = () => {};
    const { sync, storage, project, directory, envPath } = setup({
      listSecretFiles: () => {
        reached();
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    const pending = sync.syncDirectory(project, directory);
    await atSecretFiles;
    const cleanup = sync.cleanupAllDirectories(project);
    expect(storage.removeLinkedProjectV2).toHaveBeenCalled();
    release([
      {
        _id: "f1",
        path: "f1.pem",
        mode: "0600",
        environments: ["development"],
      } as SecretFileRow,
    ]);
    await Promise.all([pending, cleanup]);
    await expect(fs.access(envPath)).rejects.toThrow();
    await expect(fs.access(join(dir, "f1.pem"))).rejects.toThrow();
  });

  it("revocation cleanup deletes synced secret files but keeps an edited one", async () => {
    const { sync, project, directory } = setup({
      listSecretFiles: async () =>
        ["f1", "f2"].map(
          (id) =>
            ({
              _id: id,
              path: `${id}.pem`,
              mode: "0600",
              environments: ["development"],
            }) as SecretFileRow
        ),
    });
    await sync.syncDirectory(project, directory);
    const edited = join(dir, "f2.pem");
    await fs.chmod(edited, 0o600);
    await fs.writeFile(edited, "mine");
    expect(await sync.cleanupAllDirectories(project)).toEqual({
      deleted: 2,
      spared: 1,
      failed: [],
    });
    expect(await fs.readFile(edited, "utf-8")).toBe("mine");
    await expect(fs.access(join(dir, "f1.pem"))).rejects.toThrow();
  });

  it("an unreadable secret file keeps its manifest record through cleanup", async () => {
    const { sync, project, directory } = setup({
      listSecretFiles: async () => [
        {
          _id: "f1",
          path: "f1.pem",
          mode: "0600",
          environments: ["development"],
        } as SecretFileRow,
      ],
    });
    await sync.syncDirectory(project, directory);
    const locked = join(dir, "f1.pem");
    await fs.chmod(locked, 0o000);
    try {
      const real = await fs.realpath(locked);
      const { failed } = await sync.cleanupAllDirectories(project);
      expect(failed).toEqual([real]);
      await fs.access(locked);
      const entries = await readManifest(getManifestPath());
      expect(entries.map((e) => e.path)).toContain(real);
    } finally {
      await fs.chmod(locked, 0o600);
    }
  });

  it("does not write into a directory removed while values are in flight", async () => {
    let release: (vars: EnvironmentVariable[]) => void = () => {};
    const { sync, project, directory, envPath } = setup({
      getVariables: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const pending = sync.syncDirectory(project, directory);
    const removing = sync.removeDirectoryFromProject(project.projectId, dir);
    release([variable("API_KEY", "secret")]);
    await removing;
    expect((await pending).success).toBe(false);
    await expect(fs.access(envPath)).rejects.toThrow();
  });

  it("removing a directory deletes a synced .env but spares a hand-edited one", async () => {
    const { sync, project, directory, envPath } = setup({});
    await sync.syncDirectory(project, directory);
    await sync.removeDirectoryFromProject(project.projectId, dir);
    await expect(fs.access(envPath)).rejects.toThrow();

    const second = setup({});
    await second.sync.syncDirectory(second.project, second.directory);
    await fs.writeFile(second.envPath, "MINE=1\n");
    await second.sync.removeDirectoryFromProject(second.project.projectId, dir);
    expect(await fs.readFile(second.envPath, "utf-8")).toBe("MINE=1\n");
  });

  it("revocation cleanup spares a hand-written .env never recorded in the manifest", async () => {
    const { sync, project, envPath } = setup({});
    await fs.writeFile(envPath, "MINE=1\n");
    await recordManagedFile(join(dir, "other"), "x");
    await sync.cleanupAllDirectories(project);
    expect(await fs.readFile(envPath, "utf-8")).toBe("MINE=1\n");
  });

  it("merge keeps the user's own variables on every sync and on cleanup", async () => {
    const { sync, project, directory, envPath } = setup({});
    await fs.writeFile(envPath, "export MINE=1\n");
    const merged = { ...directory, keepLocal: true };
    const linked = { ...project, directories: [merged] };

    await sync.syncDirectory(linked, merged);
    await sync.syncDirectory(linked, merged);
    const synced = await fs.readFile(envPath, "utf-8");
    expect(synced.match(/export MINE=1/g)).toHaveLength(1);
    expect(synced.indexOf("MINE=1")).toBeLessThan(synced.indexOf("API_KEY="));

    await sync.cleanupAllDirectories(linked);
    expect(await fs.readFile(envPath, "utf-8")).toBe("export MINE=1\n");
  });

  it("refuses to sync over a merged file whose section markers are damaged", async () => {
    const { sync, project, directory, envPath } = setup({});
    await fs.writeFile(envPath, "MINE=1\n");
    const merged = { ...directory, keepLocal: true };
    await sync.syncDirectory(project, merged);
    const damaged = (await fs.readFile(envPath, "utf-8")).replace(
      "# Envpilot - End of your own variables\n",
      ""
    );
    await fs.writeFile(envPath, damaged);

    expect((await sync.syncDirectory(project, merged)).success).toBe(false);
    expect(await fs.readFile(envPath, "utf-8")).toBe(damaged);
  });

  it("unlinking a project leaves a nested project's files alone", async () => {
    const { sync, project, directory, envPath } = setup({});
    const nested = join(dir, "apps/web");
    await fs.mkdir(nested, { recursive: true });
    const other = join(nested, ".env");
    await sync.syncDirectory(project, directory);
    await fs.writeFile(other, "OTHER=1\n");
    await recordManagedFile(other, "OTHER=1\n", undefined, {
      projectId: "p2",
    });

    await sync.cleanupAllDirectories(project);

    await expect(fs.access(envPath)).rejects.toThrow();
    expect(await fs.readFile(other, "utf-8")).toBe("OTHER=1\n");
  });

  it("keeps a file another signed-in account still links, until it signs out", async () => {
    const { sync, project, directory, others, signedIn, envPath } = setup({});
    others.push({ ...project, accountId: "u2" });
    signedIn.push("u2");
    await sync.syncDirectory(project, directory);
    await sync.cleanupAllDirectories(project);
    await fs.access(envPath);

    signedIn.length = 0;
    await sync.cleanupAllDirectories(project);
    await expect(fs.access(envPath)).rejects.toThrow();
  });

  it("deletes an account's own files when another account links the folder for other environments", async () => {
    const { sync, project, directory, others, signedIn, envPath } = setup({});
    const shared = { ...directory, environments: ["production"] };
    others.push({
      ...project,
      accountId: "u2",
      directories: [{ ...shared, targetFile: ".env.production" }],
    });
    signedIn.push("u2");
    await sync.syncDirectory(project, directory);
    const theirs = join(dir, ".env.production");
    const secret = join(dir, "dev.pem");
    for (const file of [theirs, secret]) {
      await fs.writeFile(file, "x");
      await recordManagedFile(file, "x", undefined, {
        projectId: "p1",
        root: dir,
      });
    }

    await sync.cleanupAllDirectories(project);

    await expect(fs.access(envPath)).rejects.toThrow();
    await expect(fs.access(secret)).rejects.toThrow();
    await fs.access(theirs);
  });

  it("keeps only the secret files that the other account's environments use", async () => {
    const row = (id: string, environments: string[]) =>
      ({
        _id: id,
        path: `${id}.pem`,
        mode: "0600",
        environments,
      }) as SecretFileRow;
    const { sync, project, directory, others, signedIn } = setup({
      listSecretFiles: async () => [
        row("shared", ["development", "production"]),
        row("mine", ["production"]),
      ],
    });
    others.push({
      ...project,
      accountId: "u2",
      directories: [{ ...directory }],
    });
    signedIn.push("u2");
    directory.environments = ["production", "development"];
    await sync.syncDirectory(project, directory);
    await fs.access(join(dir, "mine.pem"));

    await sync.cleanupAllDirectories(project);

    await fs.access(join(dir, "shared.pem"));
    await expect(fs.access(join(dir, "mine.pem"))).rejects.toThrow();
  });

  it("removing a nested directory spares an older record the parent link may own", async () => {
    const { sync, storage, project, directory } = setup({});
    const nested = join(dir, "app");
    await fs.mkdir(nested);
    const files = ["parent.pem", ".env"].map((name) => join(nested, name));
    for (const file of files) {
      await fs.writeFile(file, "x");
      await recordManagedFile(file, "x", undefined, { projectId: "p1" });
    }
    project.directories.push({ ...directory, directoryPath: nested });
    storage.removeDirectoryFromProject.mockImplementation(async () => {
      project.directories = [directory];
    });

    await sync.removeDirectoryFromProject("p1", nested);

    await fs.access(files[0]);
    await expect(fs.access(files[1])).rejects.toThrow();
  });

  it("unlinking drops a project's claim on a file another project wrote last", async () => {
    const { sync, project } = setup({});
    const nested = join(dir, "app");
    await fs.mkdir(nested);
    const file = join(nested, ".env");
    await fs.writeFile(file, "x");
    await recordManagedFile(file, "x", undefined, {
      projectId: "p1",
      root: dir,
    });
    await recordManagedFile(file, "x", undefined, {
      projectId: "p2",
      root: nested,
    });

    await sync.cleanupAllDirectories(project);

    const entries = await readManifest(getManifestPath());
    expect(entries.find((entry) => entry.path === file)?.projectIds).toEqual([
      "p2",
    ]);
  });

  it("removing a nested directory keeps the parent link's files inside it", async () => {
    const { sync, project } = setup({});
    const nested = join(dir, "app");
    await fs.mkdir(nested);
    const record = async (file: string, root: string) => {
      await fs.writeFile(file, "x");
      await recordManagedFile(file, "x", undefined, { projectId: "p1", root });
    };
    await record(join(nested, "parent.pem"), dir);
    await record(join(nested, "own.pem"), nested);
    const directory = { ...project.directories[0], directoryPath: nested };
    project.directories.push(directory);

    await sync.removeDirectoryFromProject("p1", nested);
    await fs.access(join(nested, "parent.pem"));
    await expect(fs.access(join(nested, "own.pem"))).rejects.toThrow();
  });

  it("removes backups an earlier version recorded without an owner", async () => {
    const { sync, project, envPath } = setup({});
    const backup = `${envPath}.backup-2026`;
    await fs.writeFile(backup, "K=1");
    await recordManagedFile(backup, "K=1");
    await sync.cleanupAllDirectories(project);
    await expect(fs.access(backup)).rejects.toThrow();
  });

  it("never deletes another project's file as a stale merged file", async () => {
    const { sync, project, directory, envPath } = setup({});
    const content = "# Envpilot - Synced Environment Variables\nOTHER=1\n";
    await fs.writeFile(envPath, content);
    await recordManagedFile(envPath, content, undefined, { projectId: "p2" });
    await sync.syncDirectory(project, {
      ...directory,
      environments: ["staging", "production"],
    });
    expect(await fs.readFile(envPath, "utf-8")).toBe(content);
  });

  describe("server changes", () => {
    type Listener = (rows: Array<{ key: string; version: number }>) => void;
    const watch = (sync: SyncService) => {
      const listeners: Listener[] = [];
      sync.setConvexService({
        subscribeToVariableMetadata: (_: string, __: string, cb: Listener) =>
          `v${listeners.push(cb)}`,
        subscribeToSecretFiles: () => "f",
        unsubscribe: () => {},
      } as unknown as ConvexService);
      return listeners;
    };

    beforeEach(() => {
      openFolder = dir;
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const at = (version: number) => [{ key: "API_KEY", version }];
    const calls = (fn: () => unknown, count: number) =>
      vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(count), {
        timeout: 4000,
      });

    it("syncs a change that arrives right before the subscriptions restart", async () => {
      const getVariables = vi.fn(async () => [variable("API_KEY", "1")]);
      const { sync } = setup({ getVariables });
      const listeners = watch(sync);
      sync.startPeriodicSync();
      await vi.waitFor(() => expect(listeners).toHaveLength(1));
      listeners[0](at(1));
      await calls(getVariables, 1);
      await vi.waitFor(() =>
        expect(sync["syncedState"].size).toBeGreaterThan(0)
      );

      listeners[0](at(2));
      await sync.refreshSubscriptions();
      listeners[1](at(2));
      await calls(getVariables, 2);
      await vi.waitFor(() =>
        expect([...sync["syncedState"].values()]).toEqual(["API_KEY:2"])
      );

      listeners[1](at(2));
      expect(sync["pendingState"].size).toBe(0);
    });

    it("syncs again when a change arrives while the first sync is running", async () => {
      const release: Array<() => void> = [];
      const getVariables = vi.fn(
        () =>
          new Promise<EnvironmentVariable[]>((resolve) => {
            release.push(() => resolve([variable("API_KEY", "1")]));
          })
      );
      const { sync, project, directory } = setup({ getVariables });
      const listeners = watch(sync);
      sync.startPeriodicSync();
      await vi.waitFor(() => expect(listeners).toHaveLength(1));
      const first = sync.syncDirectory(project, directory);
      listeners[0](at(1));
      listeners[0](at(2));
      release[0]();
      await first;
      await calls(getVariables, 2);
      release[1]();
    });

    it.each(["before the pull", "during the pull"])(
      "follows a change that is undone %s and then made again",
      async (moment) => {
        let server = 1;
        let hold: Promise<void> | undefined;
        const getVariables = vi.fn(async () => {
          const value = String(server);
          await hold;
          return [variable("API_KEY", value)];
        });
        const { sync, envPath } = setup({ getVariables });
        const listeners = watch(sync);
        const publish = (version: number) => {
          server = version;
          listeners[0](at(version));
        };
        const settled = (version: number) =>
          vi.waitFor(
            async () => {
              expect(await fs.readFile(envPath, "utf-8")).toContain(
                `API_KEY=${version}`
              );
              expect([...sync["syncedState"].values()]).toEqual([
                `API_KEY:${version}`,
              ]);
              expect(sync["pendingState"].size).toBe(0);
            },
            { timeout: 4000 }
          );
        sync.startPeriodicSync();
        await vi.waitFor(() => expect(listeners).toHaveLength(1));
        publish(1);
        await settled(1);

        let release = () => {};
        if (moment === "during the pull") {
          hold = new Promise((resolve) => (release = resolve));
        }
        publish(2);
        if (moment === "during the pull") await calls(getVariables, 2);
        publish(1);
        release();
        if (moment === "during the pull") await calls(getVariables, 3);
        await settled(1);
        publish(2);
        await settled(2);
      },
      15000
    );

    it("does not watch until syncing starts, nor while it is paused", async () => {
      const { sync } = setup({});
      const listeners = watch(sync);
      await sync.refreshSubscriptions();
      expect(listeners).toHaveLength(0);
      sync.startPeriodicSync();
      await vi.waitFor(() => expect(listeners).toHaveLength(1));
      sync.pause();
      await sync.refreshSubscriptions();
      expect(listeners).toHaveLength(1);
    });

    it("a refresh that was already waiting does not outlive a pause", async () => {
      const { sync } = setup({});
      const listeners = watch(sync);
      sync.startPeriodicSync();
      const refresh = sync.refreshSubscriptions();
      sync.pause();
      await refresh;
      expect(listeners).toHaveLength(0);
    });

    it("watches only directories inside the open folders", async () => {
      const { sync } = setup({});
      const listeners = watch(sync);
      openFolder = join(dir, "somewhere-else");
      sync.startPeriodicSync();
      await sync.refreshSubscriptions();
      expect(listeners).toHaveLength(0);
      openFolder = dir;
      await sync.refreshSubscriptions();
      expect(listeners).toHaveLength(1);
    });
  });

  it("removes a secret file that was deleted on the server", async () => {
    const file = (id: string) =>
      ({
        _id: id,
        path: `${id}.pem`,
        mode: "0600",
        environments: ["development"],
      }) as SecretFileRow;
    let files = [file("keep"), file("gone")];
    const { sync, project, directory } = setup({
      listSecretFiles: async () => files,
    });
    await sync.syncDirectory(project, directory);
    await fs.access(join(dir, "gone.pem"));

    files = [file("keep")];
    await sync.syncDirectory(project, directory);
    await expect(fs.access(join(dir, "gone.pem"))).rejects.toThrow();
    await fs.access(join(dir, "keep.pem"));
  });

  it("never mistakes an older link's own target file for a deleted secret file", async () => {
    const { sync, project, directory } = setup({ writable: false });
    directory.targetFile = "config";
    await sync.syncDirectory(project, directory);
    await sync.syncDirectory(project, directory);
    expect(await fs.readFile(join(dir, "config"), "utf-8")).toContain(
      "API_KEY=secret"
    );
  });

  it.each([
    ["another project", { projectId: "p2" }],
    ["another linked folder", { projectId: "p1", root: "/elsewhere" }],
  ])("does not replace a secret file that %s synced", async (_, owner) => {
    const { sync, project, directory } = setup({
      listSecretFiles: async () => [
        {
          _id: "key",
          path: "key.pem",
          mode: "0600",
          environments: ["development"],
        } as SecretFileRow,
      ],
    });
    const file = join(dir, "key.pem");
    await fs.writeFile(file, "theirs");
    await recordManagedFile(file, "theirs", undefined, {
      root: dir,
      fromServer: true,
      ...owner,
    });
    await sync.syncDirectory(project, directory);
    expect(await fs.readFile(file, "utf-8")).toBe("theirs");
  });

  it("skip leaves the directory unlinked and the file untouched", async () => {
    const { sync, storage, envPath } = setup({});
    await fs.writeFile(envPath, "MINE=1\n");
    const linked = await sync.linkProjectWithDirectory(
      "p1",
      "Demo",
      "o1",
      "Org",
      "token",
      0,
      { directoryPath: dir, conflictStrategy: "skip" }
    );
    expect(linked).toBeNull();
    expect(storage.addLinkedProjectV2).not.toHaveBeenCalled();
    expect(await fs.readFile(envPath, "utf-8")).toBe("MINE=1\n");
  });

  it("treats any non-empty existing file as a conflict", async () => {
    const { sync, envPath } = setup({});
    await fs.writeFile(envPath, "export lower_key = value\n");
    const conflict = await sync.checkForConflicts(dir, ".env", ["development"]);
    expect(conflict.hasConflict).toBe(true);
    expect(conflict.existingVariableCount).toBe(1);
  });
});
