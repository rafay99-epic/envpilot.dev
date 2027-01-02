import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import builtinFs, * as fs from "fs/promises";
import { syncBuiltinESMExports } from "module";
import * as os from "os";
import * as path from "path";
import {
  forgetManagedFile,
  getManifestPath,
  hashContent,
  purgeManagedFiles,
  purgeManagedFilesFiltered,
  readManifest,
  recordManagedFile,
  releaseProjectFiles,
  removeTempFiles,
  retryPendingRemovals,
  splitLocal,
  wrapLocal,
  writeManagedFile,
} from "./managedFiles";

describe("managedFiles", () => {
  let tmpDir: string;
  let manifestPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "envpilot-managed-"));
    manifestPath = path.join(tmpDir, "manifest.json");
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("resolves the default manifest inside the throwaway test home", () => {
    expect(getManifestPath()).toContain("envpilot-test-home-");
  });

  describe("splitLocal", () => {
    const merged = `# header\n${wrapLocal("MINE=1\n")}K=1\n`;
    const [start, , end] = wrapLocal("MINE=1\n").split("\n");

    it("finds the user's section, also after a CRLF save", () => {
      expect(splitLocal(merged).local).toBe("MINE=1\n");
      const crlf = splitLocal(merged.replace(/\n/g, "\r\n"));
      expect(crlf).toMatchObject({ local: "MINE=1\r\n", isDamaged: false });
    });

    it("notices when either marker line is missing", () => {
      expect(splitLocal(merged.replace(`${start}\n`, "")).isDamaged).toBe(true);
      expect(splitLocal(merged.replace(`${end}\n`, "")).isDamaged).toBe(true);
      expect(splitLocal(`K="${start}"\n`).isDamaged).toBe(false);
    });
  });

  describe("recordManagedFile", () => {
    it("creates manifest with resolved path + sha256 of content", async () => {
      const filePath = path.join(tmpDir, "test.env");
      const content = "SECRET_KEY=abc123";
      await fs.writeFile(filePath, content);

      await recordManagedFile(filePath, content, manifestPath);

      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(1);
      expect(entries[0].path).toBe(path.resolve(filePath));
      expect(entries[0].sha256).toBe(hashContent(content));

      const raw = await fs.readFile(manifestPath, "utf-8");
      const parsed = JSON.parse(raw);
      expect(parsed).toHaveLength(1);
    });

    it("upserts same path twice (one entry, latest hash)", async () => {
      const filePath = path.join(tmpDir, "test.env");
      const content1 = "SECRET_KEY=abc123";
      const content2 = "SECRET_KEY=xyz789";
      await fs.writeFile(filePath, content1);

      await recordManagedFile(filePath, content1, manifestPath);
      await recordManagedFile(filePath, content2, manifestPath);

      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(1);
      expect(entries[0].path).toBe(path.resolve(filePath));
      expect(entries[0].sha256).toBe(hashContent(content2));
    });
  });

  describe("forgetManagedFile", () => {
    it("removes the entry", async () => {
      const filePath = path.join(tmpDir, "test.env");
      const content = "SECRET_KEY=abc123";
      await fs.writeFile(filePath, content);

      await recordManagedFile(filePath, content, manifestPath);
      let entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(1);

      await forgetManagedFile(filePath, manifestPath);
      entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(0);
    });

    it("is a no-op when entry absent", async () => {
      const filePath = path.join(tmpDir, "nonexistent.env");

      await forgetManagedFile(filePath, manifestPath);

      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(0);
    });
  });

  describe("readManifest", () => {
    it("returns [] for a missing manifest", async () => {
      const entries = await readManifest(
        path.join(tmpDir, "does-not-exist.json")
      );
      expect(entries).toEqual([]);
    });

    it("ignores a list of environments that is not all text", async () => {
      await fs.writeFile(
        manifestPath,
        JSON.stringify([{ path: "/a", sha256: "x", environments: [123] }])
      );
      expect(await readManifest(manifestPath)).toEqual([
        { path: "/a", sha256: "x" },
      ]);
    });

    it("returns [] for a corrupt-JSON manifest", async () => {
      await fs.mkdir(path.dirname(manifestPath), { recursive: true });
      await fs.writeFile(manifestPath, "not valid json{{{");

      const entries = await readManifest(manifestPath);
      expect(entries).toEqual([]);
    });
  });

  describe("purgeManagedFiles", () => {
    it("deletes file whose content matches recorded hash, spares modified file", async () => {
      const file1 = path.join(tmpDir, "synced.env");
      const file2 = path.join(tmpDir, "edited.env");
      const content1 = "KEY=value1";
      const content2 = "KEY=value2";
      await fs.writeFile(file1, content1);
      await fs.writeFile(file2, content2);

      await recordManagedFile(file1, content1, manifestPath);
      await recordManagedFile(file2, content2, manifestPath);

      await fs.writeFile(file2, "KEY=modified");

      const result = await purgeManagedFiles(manifestPath);
      expect(result.deleted).toBe(1);
      expect(result.spared).toBe(1);

      await expect(fs.access(file1)).rejects.toThrow();
      await expect(fs.access(file2)).resolves.toBeUndefined();
    });

    it("skips already-deleted files without error", async () => {
      const filePath = path.join(tmpDir, "ghost.env");
      const content = "KEY=value";
      await fs.writeFile(filePath, content);

      await recordManagedFile(filePath, content, manifestPath);

      await fs.unlink(filePath);

      const result = await purgeManagedFiles(manifestPath);
      expect(result.deleted).toBe(0);
      expect(result.spared).toBe(0);
    });

    it("purges a chmod-0o444 read-only file", async () => {
      const filePath = path.join(tmpDir, "readonly.env");
      const content = "KEY=secret";
      await fs.writeFile(filePath, content);
      await fs.chmod(filePath, 0o444);

      await recordManagedFile(filePath, content, manifestPath);

      const statBefore = await fs.stat(filePath);
      expect(statBefore.mode & 0o222).toBe(0);

      const result = await purgeManagedFiles(manifestPath);
      expect(result.deleted).toBe(1);
      expect(result.spared).toBe(0);

      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it("removes the manifest itself after purging", async () => {
      const filePath = path.join(tmpDir, "test.env");
      const content = "KEY=value";
      await fs.writeFile(filePath, content);

      await recordManagedFile(filePath, content, manifestPath);
      await expect(fs.access(manifestPath)).resolves.toBeUndefined();

      await purgeManagedFiles(manifestPath);
      await expect(fs.access(manifestPath)).rejects.toThrow();
    });

    it("returns {deleted:0, spared:0} for a missing manifest", async () => {
      const result = await purgeManagedFiles(
        path.join(tmpDir, "no-manifest.json")
      );
      expect(result).toEqual({ deleted: 0, spared: 0 });
    });
  });

  describe("purgeManagedFilesFiltered", () => {
    it("gives back the user's own variables, even ones edited since the sync", async () => {
      const filePath = path.join(tmpDir, "merged.env");
      const render = (local: string) =>
        `# header\n${wrapLocal(local)}K=secret\n`;
      await recordManagedFile(filePath, render("MINE=1\n"), manifestPath);
      await fs.writeFile(filePath, render("MINE=2\n"));

      const result = await purgeManagedFilesFiltered(() => true, manifestPath);

      expect(result).toEqual({ deleted: 1, spared: 0, failed: 0 });
      expect(await fs.readFile(filePath, "utf-8")).toBe("MINE=2\n");
    });

    it("deletes only files selected by the filter, keeps the rest listed", async () => {
      const inScope = path.join(tmpDir, "workspace", "a.env");
      const outOfScope = path.join(tmpDir, "elsewhere", "b.env");
      await fs.mkdir(path.dirname(inScope), { recursive: true });
      await fs.mkdir(path.dirname(outOfScope), { recursive: true });
      const content = "KEY=value";
      await fs.writeFile(inScope, content);
      await fs.writeFile(outOfScope, content);
      await recordManagedFile(inScope, content, manifestPath);
      await recordManagedFile(outOfScope, content, manifestPath);

      const result = await purgeManagedFilesFiltered(
        (p) => p.startsWith(path.join(tmpDir, "workspace") + path.sep),
        manifestPath
      );

      expect(result).toEqual({ deleted: 1, spared: 0, failed: 0 });
      await expect(fs.access(inScope)).rejects.toThrow();
      await expect(fs.access(outOfScope)).resolves.toBeUndefined();

      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(1);
      expect(entries[0].path).toBe(path.resolve(outOfScope));
    });

    it("spares hand-edited files and keeps their manifest entries", async () => {
      const filePath = path.join(tmpDir, "edited.env");
      const content = "KEY=original";
      await fs.writeFile(filePath, content);
      await recordManagedFile(filePath, content, manifestPath);
      await fs.writeFile(filePath, "KEY=hand-edited");

      const result = await purgeManagedFilesFiltered(() => true, manifestPath);

      expect(result).toEqual({ deleted: 0, spared: 1, failed: 0 });
      await expect(fs.access(filePath)).resolves.toBeUndefined();
      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(1);
    });

    it("retries a file that could not be deleted", async () => {
      const folder = path.join(tmpDir, "locked");
      const filePath = path.join(folder, ".env");
      await fs.mkdir(folder);
      await fs.writeFile(filePath, "K=1");
      await recordManagedFile(filePath, "K=1", manifestPath);
      await fs.chmod(folder, 0o500);
      try {
        const result = await purgeManagedFilesFiltered(
          () => true,
          manifestPath
        );
        expect(result.failed).toBe(1);
      } finally {
        await fs.chmod(folder, 0o700);
      }
      expect((await retryPendingRemovals(manifestPath)).deleted).toBe(1);
    });

    it("keeps the manifest file itself (unlike purgeManagedFiles)", async () => {
      const filePath = path.join(tmpDir, "synced.env");
      const content = "KEY=value";
      await fs.writeFile(filePath, content);
      await recordManagedFile(filePath, content, manifestPath);

      await purgeManagedFilesFiltered(() => true, manifestPath);

      await expect(fs.access(manifestPath)).resolves.toBeUndefined();
      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(0);
    });

    it("drops stale entries for files already deleted from disk", async () => {
      const filePath = path.join(tmpDir, "ghost.env");
      const content = "KEY=value";
      await fs.writeFile(filePath, content);
      await recordManagedFile(filePath, content, manifestPath);
      await fs.unlink(filePath);

      const result = await purgeManagedFilesFiltered(() => true, manifestPath);

      expect(result).toEqual({ deleted: 0, spared: 0, failed: 0 });
      const entries = await readManifest(manifestPath);
      expect(entries).toHaveLength(0);
    });

    it("purges read-only (0o444) files", async () => {
      const filePath = path.join(tmpDir, "readonly.env");
      const content = "KEY=secret";
      await fs.writeFile(filePath, content);
      await fs.chmod(filePath, 0o444);
      await recordManagedFile(filePath, content, manifestPath);

      const result = await purgeManagedFilesFiltered(() => true, manifestPath);

      expect(result.deleted).toBe(1);
      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it("returns zeros for a missing manifest", async () => {
      const result = await purgeManagedFilesFiltered(
        () => true,
        path.join(tmpDir, "no-manifest.json")
      );
      expect(result).toEqual({ deleted: 0, spared: 0, failed: 0 });
    });
  });
});

describe("releaseProjectFiles", () => {
  let dir: string;
  let manifest: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "envpilot-owners-"));
    manifest = path.join(dir, "manifest.json");
    file = path.join(dir, "shared.pem");
  });

  afterEach(async () => {
    await fs.chmod(dir, 0o700);
    await fs.rm(dir, { recursive: true, force: true });
  });

  const write = async (content: string, projectId: string) => {
    await fs.writeFile(file, content);
    await recordManagedFile(file, content, manifest, { projectId: projectId });
  };
  const release = (projectId: string) =>
    releaseProjectFiles(projectId, () => true, undefined, manifest);

  it("keeps a file another project wrote last, then deletes it with its last owner", async () => {
    await write("bytes", "proj-a");
    await write("bytes", "proj-b");

    expect(await release("proj-a")).toEqual({
      deleted: 0,
      spared: 0,
      failed: [],
    });
    expect((await readManifest(manifest))[0].projectIds).toEqual(["proj-b"]);

    expect((await release("proj-b")).deleted).toBe(1);
    await expect(fs.access(file)).rejects.toThrow();
    expect(await readManifest(manifest)).toHaveLength(0);
  });

  it("deletes the departing project's bytes even when another owner remains", async () => {
    await write("a-bytes", "proj-a");
    await write("b-bytes", "proj-b");

    expect((await release("proj-b")).deleted).toBe(1);
    await expect(fs.access(file)).rejects.toThrow();
    expect((await readManifest(manifest))[0].projectIds).toEqual(["proj-a"]);
  });

  it("writes the file and its record as one step across windows", async () => {
    await Promise.all(
      ["one", "two", "three"].map((content) =>
        writeManagedFile(
          file,
          content,
          0o400,
          { mode: "writable", projectId: "proj-a" },
          manifest
        )
      )
    );
    const [entry] = await readManifest(manifest);
    expect(entry.sha256).toBe(hashContent(await fs.readFile(file)));
    expect((await fs.stat(file)).mode & 0o777).toBe(0o400);
  });

  it("never leaves a secret on disk that it could not record", async () => {
    await fs.mkdir(`${manifest}.tmp`);
    await expect(
      writeManagedFile(file, "secret", 0o600, {}, manifest)
    ).rejects.toThrow();
    await expect(fs.access(file)).rejects.toThrow();
  });

  it("puts the old file back when it could not record the new one", async () => {
    const old = `K=1\n${wrapLocal("MINE=1")}`;
    await fs.writeFile(file, old, { mode: 0o400 });
    await fs.mkdir(`${manifest}.tmp`);
    await expect(
      writeManagedFile(file, "K=2", 0o600, {}, manifest)
    ).rejects.toThrow();
    expect(await fs.readFile(file, "utf-8")).toBe(old);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o400);
    expect((await fs.readdir(dir)).sort()).toEqual([
      "manifest.json.tmp",
      "shared.pem",
    ]);
  });

  it("removes copies left by a window that was killed while saving", async () => {
    const leftover = `${file}.tmp-envpilot.0123456789ab`;
    await write("secret", "proj-a");
    await fs.writeFile(leftover, "old secret", { mode: 0o400 });
    await release("proj-a");
    await expect(fs.access(leftover)).rejects.toThrow();

    await fs.writeFile(leftover, "old secret", { mode: 0o400 });
    await writeManagedFile(file, "new", 0o600, {}, manifest);
    await expect(fs.access(leftover)).rejects.toThrow();
  });

  it("removes those copies even when the file itself is kept or gone", async () => {
    const leftover = `${file}.tmp-envpilot.0123456789ab`;
    await write("secret", "proj-a");
    await fs.writeFile(file, "edited");
    await fs.writeFile(leftover, "old secret");
    expect(await release("proj-a")).toMatchObject({ spared: 1 });
    await expect(fs.access(leftover)).rejects.toThrow();

    await write("secret", "proj-a");
    await fs.unlink(file);
    await fs.writeFile(leftover, "old secret");
    await release("proj-a");
    await expect(fs.access(leftover)).rejects.toThrow();
  });

  it("removes the copies of every recorded file at startup", async () => {
    await write("secret", "proj-a");
    await fs.writeFile(`${file}.tmp-envpilot.0123456789ab`, "old secret");
    await removeTempFiles(manifest);
    expect((await fs.readdir(dir)).sort()).toEqual([
      "manifest.json",
      "shared.pem",
    ]);
  });

  it("puts a symlink back as a symlink, and leaves its target alone", async () => {
    const target = path.join(dir, "target");
    await fs.writeFile(target, "theirs", { mode: 0o640 });
    await fs.symlink(target, file);
    await fs.mkdir(`${manifest}.tmp`);
    await expect(
      writeManagedFile(file, "new", 0o600, {}, manifest)
    ).rejects.toThrow();
    expect(await fs.readlink(file)).toBe(target);
    expect(await fs.readFile(target, "utf-8")).toBe("theirs");
    expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
  });

  it("still replaces a symlink where creating symlinks is not allowed", async () => {
    const target = path.join(dir, "target");
    await fs.writeFile(target, "theirs");
    await fs.symlink(target, file);
    const symlink = builtinFs.symlink;
    builtinFs.symlink = async () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    };
    syncBuiltinESMExports();
    try {
      await writeManagedFile(file, "new", 0o600, {}, manifest);
    } finally {
      builtinFs.symlink = symlink;
      syncBuiltinESMExports();
    }
    expect(await fs.readFile(file, "utf-8")).toBe("new");
    expect(await fs.readFile(target, "utf-8")).toBe("theirs");
  });

  it("leaves no copy of the old file behind after a write", async () => {
    await fs.writeFile(file, "old", { mode: 0o400 });
    await writeManagedFile(file, "new", 0o400, {}, manifest);
    expect(await fs.readFile(file, "utf-8")).toBe("new");
    expect((await fs.readdir(dir)).sort()).toEqual([
      "manifest.json",
      "shared.pem",
    ]);
  });

  it("keeps a downloaded file the user edited between our section comments", async () => {
    const details = { projectId: "proj-a", fromServer: true };
    const original = `x\n${wrapLocal("A=1")}`;
    await recordManagedFile(file, original, manifest, details);
    const edited = `x\n${wrapLocal("A=2")}`;
    await fs.writeFile(file, edited);
    expect(await release("proj-a")).toMatchObject({ deleted: 0, spared: 1 });
    expect(await fs.readFile(file, "utf-8")).toBe(edited);
  });

  it("names a file it could not delete and removes it on a later retry", async () => {
    await write("secret", "proj-a");
    await fs.chmod(dir, 0o500);
    const held = path.join(os.tmpdir(), `envpilot-held-${process.pid}.json`);
    await fs.copyFile(manifest, held);
    const onRelease = vi.fn();
    try {
      const result = await releaseProjectFiles(
        "proj-a",
        () => true,
        onRelease,
        held
      );
      expect(onRelease).not.toHaveBeenCalled();
      expect(result).toEqual({ deleted: 0, spared: 0, failed: [file] });
      expect(await fs.readFile(file, "utf-8")).toBe("secret");

      await fs.chmod(dir, 0o700);
      expect((await retryPendingRemovals(held)).deleted).toBe(1);
      await expect(fs.access(file)).rejects.toThrow();
    } finally {
      await fs.rm(held, { force: true });
    }
  });

  it("deletes a downloaded secret file whole, even if it holds our section comments", async () => {
    const file = path.join(dir, "key.pem");
    const content = `x\n${wrapLocal("SECRET=token")}`;
    await fs.writeFile(file, content);
    await recordManagedFile(file, content, manifest, {
      projectId: "proj-a",
      fromServer: true,
    });
    await releaseProjectFiles("proj-a", () => true, undefined, manifest);
    await expect(fs.access(file)).rejects.toThrow();
  });

  it("migrates the single-owner shape written by earlier builds", async () => {
    const file = path.join(dir, "old.pem");
    await fs.writeFile(
      manifest,
      JSON.stringify([{ path: file, sha256: "abc", projectId: "proj-a" }])
    );
    const entries = await readManifest(manifest);
    expect(entries[0].projectIds).toEqual(["proj-a"]);
  });
});

describe("manifest locking", () => {
  let dir: string;
  let manifest: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "envpilot-lock-"));
    manifest = path.join(dir, "manifest.json");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("does not lose an owner when writers interleave IN THIS PROCESS", async () => {
    const file = path.join(dir, "shared.pem");
    await fs.writeFile(file, "bytes");

    await Promise.all([
      recordManagedFile(file, "bytes", manifest, { projectId: "proj-a" }),
      recordManagedFile(file, "bytes", manifest, { projectId: "proj-b" }),
      recordManagedFile(file, "bytes", manifest, { projectId: "proj-c" }),
    ]);

    const entries = await readManifest(manifest);
    expect(entries).toHaveLength(1);
    expect([...(entries[0].projectIds ?? [])].sort()).toEqual([
      "proj-a",
      "proj-b",
      "proj-c",
    ]);
  });

  it("takes over at once when the process holding the lock is gone", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await fs.writeFile(`${manifest}.lock`, String(pid));
    const startedAt = Date.now();
    await recordManagedFile(path.join(dir, "a"), "x", manifest);
    expect(await readManifest(manifest)).toHaveLength(1);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("releases the lock so later writers are not blocked by a dead one", async () => {
    const file = path.join(dir, "a.pem");
    await fs.writeFile(file, "x");
    await recordManagedFile(file, "x", manifest, { projectId: "proj-a" });
    await expect(fs.access(`${manifest}.lock`)).rejects.toBeTruthy();
  });

  it("breaks a lock whose holder left no heartbeat", async () => {
    const lockPath = `${manifest}.lock`;
    await fs.writeFile(lockPath, "");
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(lockPath, old, old);

    const file = path.join(dir, "b.pem");
    await fs.writeFile(file, "y");
    await recordManagedFile(file, "y", manifest, { projectId: "proj-a" });

    const entries = await readManifest(manifest);
    expect(entries).toHaveLength(1);
  });
});
