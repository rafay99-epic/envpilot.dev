import { createHash, randomBytes, randomUUID } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { pathsEqual } from "./paths";
import { isPidAlive } from "./unsyncState";

export interface ManagedFileEntry {
  path: string;
  sha256: string;
  mode?: "strict-readonly" | "readonly-with-request" | "writable";
  projectIds?: string[];
  root?: string;
  environments?: string[];
  lastWriter?: string;
  removalPending?: boolean;
  fromServer?: boolean;
}

export interface ReleaseResult {
  deleted: number;
  spared: number;
  failed: string[];
}

export function getManifestPath(homedir: string = os.homedir()): string {
  return path.join(homedir, ".envpilot", "vscode-managed-files.json");
}

const LOCAL_START = "# Envpilot - Your own variables (kept on every sync)";
const LOCAL_END = "# Envpilot - End of your own variables";

export function wrapLocal(local: string): string {
  return `${LOCAL_START}\n${local.replace(/\n*$/, "\n")}${LOCAL_END}\n`;
}

function findLines(text: string, line: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (
    let at = text.indexOf(line);
    at !== -1;
    at = text.indexOf(line, at + 1)
  ) {
    const ending = /^\r?\n|^$/.exec(text.slice(at + line.length));
    if ((at === 0 || text[at - 1] === "\n") && ending) {
      found.push([at, at + line.length + ending[0].length]);
    }
  }
  return found;
}

export function splitLocal(content: string | Buffer): {
  managed: Buffer;
  local: string | null;
  isDamaged: boolean;
} {
  const bytes = Buffer.from(content as string);
  const text = bytes.toString("latin1");
  const start = findLines(text, LOCAL_START)[0];
  const end = findLines(text, LOCAL_END).at(-1);
  if (!start || !end || end[0] < start[1]) {
    return { managed: bytes, local: null, isDamaged: Boolean(start || end) };
  }
  return {
    managed: Buffer.concat([
      bytes.subarray(0, start[0]),
      bytes.subarray(end[1]),
    ]),
    local: bytes.subarray(start[1], end[0]).toString("utf-8"),
    isDamaged: false,
  };
}

export function hashContent(
  content: string | Buffer,
  fromServer = false
): string {
  const bytes = fromServer ? content : splitLocal(content).managed;
  return createHash("sha256").update(bytes).digest("hex");
}

export function isUnchanged(
  entry: Pick<ManagedFileEntry, "sha256" | "fromServer">,
  content: string | Buffer
): boolean {
  return hashContent(content, entry.fromServer) === entry.sha256;
}

export async function readManifest(
  manifestPath: string
): Promise<ManagedFileEntry[]> {
  return loadManifest(manifestPath).catch(() => []);
}

export async function loadManifest(
  manifestPath: string
): Promise<ManagedFileEntry[]> {
  try {
    const raw = await fs.readFile(manifestPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("Manifest is not a list");
    const entries = parsed.filter(
      (e): e is ManagedFileEntry =>
        typeof e?.path === "string" && typeof e?.sha256 === "string"
    );
    for (const e of entries) {
      const legacy = (e as { projectId?: unknown }).projectId;
      if (typeof legacy === "string" && e.projectIds === undefined) {
        e.projectIds = [legacy];
      }
      if (typeof e.lastWriter !== "string") delete e.lastWriter;
      if (
        !Array.isArray(e.environments) ||
        e.environments.some((name) => typeof name !== "string")
      ) {
        delete e.environments;
      }
      delete (e as { projectId?: unknown }).projectId;
      if (
        !Array.isArray(e.projectIds) ||
        e.projectIds.some((id) => typeof id !== "string")
      ) {
        delete e.projectIds;
      }
    }
    for (const e of entries) {
      if (
        e.mode !== "strict-readonly" &&
        e.mode !== "readonly-with-request" &&
        e.mode !== "writable"
      ) {
        delete e.mode;
      }
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_RENEW_MS = 2_000;
const LOCK_RETRY_MS = 25;
const LOCK_MAX_WAIT_MS = 60_000;

function isHolderGone(holder: string): boolean {
  const pid = Number.parseInt(holder, 10);
  return pid > 0 && !isPidAlive(pid);
}

function readLock(lockPath: string): Promise<string | null> {
  return fs.readFile(lockPath, "utf-8").catch(() => null);
}

function ageOf(filePath: string): Promise<number> {
  return fs.stat(filePath).then(
    (s) => Date.now() - s.mtimeMs,
    () => 0
  );
}

async function createLock(lockPath: string, holder: string): Promise<void> {
  const claimPath = `${lockPath}.${randomUUID()}`;
  await fs.writeFile(claimPath, holder);
  try {
    await fs.link(claimPath, lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
    await fs.writeFile(lockPath, holder, { flag: "wx" });
  } finally {
    await fs.unlink(claimPath).catch(() => {});
  }
}

async function removeLockOf(lockPath: string, holder: string): Promise<void> {
  const id = createHash("sha256").update(holder).digest("hex").slice(0, 16);
  const markerPath = `${lockPath}.${id}.gone`;
  try {
    await fs.writeFile(markerPath, "", { flag: "wx" });
  } catch {
    if ((await ageOf(markerPath)) > LOCK_STALE_MS) {
      await fs.unlink(markerPath).catch(() => {});
    }
    return;
  }
  try {
    if ((await readLock(lockPath)) === holder) await fs.unlink(lockPath);
  } catch {
  } finally {
    await fs.unlink(markerPath).catch(() => {});
  }
}

async function withFileLock<T>(
  manifestPath: string,
  fn: () => Promise<T>
): Promise<T> {
  const lockPath = `${manifestPath}.lock`;
  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  const self = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  for (;;) {
    try {
      await createLock(lockPath, self);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = await readLock(lockPath);
      if (
        holder !== null &&
        (isHolderGone(holder) || (await ageOf(lockPath)) > LOCK_STALE_MS)
      ) {
        await removeLockOf(lockPath, holder);
      }
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for the managed-file manifest lock");
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }

  const now = new Date();
  const heartbeat = setInterval(() => {
    void fs.utimes(lockPath, now, new Date()).catch(() => {});
  }, LOCK_RENEW_MS);
  heartbeat.unref?.();

  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    if ((await readLock(lockPath)) === self) {
      await fs.unlink(lockPath).catch(() => {});
    }
  }
}

let manifestChain: Promise<unknown> = Promise.resolve();
function withManifestLock<T>(
  manifestPath: string,
  fn: () => Promise<T>
): Promise<T> {
  const run = () => withFileLock(manifestPath, fn);
  const p = manifestChain.then(run, run);
  manifestChain = p.catch(() => {});
  return p;
}

async function writeManifest(
  manifestPath: string,
  entries: ManagedFileEntry[]
): Promise<void> {
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  const tmpPath = `${manifestPath}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(entries, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    await fs.rename(tmpPath, manifestPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

const TEMP_SUFFIX = ".tmp-envpilot.";

function tempPathFor(filePath: string): string {
  return `${filePath}${TEMP_SUFFIX}${randomBytes(6).toString("hex")}`;
}

async function allowReplacing(filePath: string): Promise<void> {
  if (process.platform !== "win32") return;
  await fs.chmod(filePath, 0o600).catch(() => {});
}

async function removeTempFilesOf(filePath: string): Promise<void> {
  const directory = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}${TEMP_SUFFIX}`;
  const names = await fs.readdir(directory).catch((): string[] => []);
  for (const name of names.filter((name) => name.startsWith(prefix))) {
    const tempPath = path.join(directory, name);
    await allowReplacing(tempPath);
    await fs.unlink(tempPath).catch(() => {});
  }
}

export async function removeTempFiles(
  manifestPath: string = getManifestPath()
): Promise<void> {
  await withManifestLock(manifestPath, async () => {
    const entries = await readManifest(manifestPath);
    await Promise.all(entries.map((entry) => removeTempFilesOf(entry.path)));
  });
}

async function copyOf(filePath: string): Promise<string | null> {
  const copyPath = tempPathFor(filePath);
  const isLinkCopied = await fs
    .readlink(filePath)
    .then((target) => fs.symlink(target, copyPath))
    .then(
      () => true,
      () => false
    );
  if (isLinkCopied) return copyPath;
  try {
    await fs.copyFile(filePath, copyPath, fs.constants.COPYFILE_EXCL);
    return copyPath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

type EntryDetails = Pick<
  ManagedFileEntry,
  "mode" | "root" | "environments" | "fromServer"
> & {
  projectId?: string;
};

function withEntry(
  entries: ManagedFileEntry[],
  filePath: string,
  content: string | Buffer,
  { mode, projectId, root, environments, fromServer }: EntryDetails
): ManagedFileEntry[] {
  const resolved = path.resolve(filePath);
  const previous = entries.find((e) => pathsEqual(e.path, resolved));
  const owners = new Set(previous?.projectIds ?? []);
  if (projectId) owners.add(projectId);

  return [
    ...entries.filter((e) => !pathsEqual(e.path, resolved)),
    {
      path: resolved,
      sha256: hashContent(content, fromServer),
      ...(mode ? { mode } : {}),
      ...(owners.size > 0 ? { projectIds: [...owners] } : {}),
      ...(projectId ? { lastWriter: projectId } : {}),
      ...(root ? { root } : {}),
      ...(environments ? { environments } : {}),
      ...(fromServer ? { fromServer } : {}),
    },
  ];
}

export async function recordManagedFile(
  filePath: string,
  content: string | Buffer,
  manifestPath: string = getManifestPath(),
  details: EntryDetails = {}
): Promise<void> {
  try {
    await withManifestLock(manifestPath, async () => {
      const entries = await readManifest(manifestPath);
      await writeManifest(
        manifestPath,
        withEntry(entries, filePath, content, details)
      );
    });
  } catch {}
}

export async function writeManagedFile(
  filePath: string,
  content: string,
  permissions: number,
  details: EntryDetails,
  manifestPath: string = getManifestPath()
): Promise<void> {
  await withManifestLock(manifestPath, async () => {
    const entries = await readManifest(manifestPath);
    await removeTempFilesOf(filePath);
    const tmpPath = tempPathFor(filePath);
    const oldPath = await copyOf(filePath);
    try {
      await fs.writeFile(tmpPath, content, { mode: 0o600, flag: "wx" });
      await fs.chmod(tmpPath, permissions);
      await allowReplacing(filePath);
      await fs.rename(tmpPath, filePath);
      await writeManifest(
        manifestPath,
        withEntry(entries, filePath, content, details)
      );
    } catch (error) {
      await allowReplacing(filePath);
      if (oldPath) await fs.rename(oldPath, filePath);
      else await fs.unlink(filePath).catch(() => {});
      throw error;
    } finally {
      await removeTempFilesOf(filePath);
    }
  });
}

export async function renameManagedFile(
  oldPath: string,
  newPath: string,
  manifestPath: string = getManifestPath()
): Promise<void> {
  try {
    await withManifestLock(manifestPath, async () => {
      const entries = await readManifest(manifestPath);
      const entry = entries.find((e) => pathsEqual(e.path, oldPath));
      if (!entry) return;
      entry.path = path.resolve(newPath);
      await writeManifest(manifestPath, entries);
    });
  } catch {}
}

export async function forgetManagedFile(
  filePath: string,
  manifestPath: string = getManifestPath()
): Promise<void> {
  try {
    await withManifestLock(manifestPath, async () => {
      const entries = await readManifest(manifestPath);
      const next = entries.filter((e) => !pathsEqual(e.path, filePath));
      if (next.length === entries.length) return;
      await writeManifest(manifestPath, next);
    });
  } catch {}
}

async function removeIfUnchanged(
  entry: ManagedFileEntry
): Promise<"deleted" | "spared" | "failed" | "missing"> {
  await removeTempFilesOf(entry.path);
  let content: Buffer;
  try {
    content = await fs.readFile(entry.path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "failed";
  }
  if (!isUnchanged(entry, content)) return "spared";

  const local = entry.fromServer ? null : splitLocal(content).local;
  const tmpPath = tempPathFor(entry.path);
  try {
    await fs.chmod(entry.path, 0o600);
    if (local?.trim()) {
      await fs.writeFile(tmpPath, local, { mode: 0o600, flag: "wx" });
      await fs.rename(tmpPath, entry.path);
    } else {
      await fs.unlink(entry.path);
    }
    return "deleted";
  } catch {
    await fs.unlink(tmpPath).catch(() => {});
    return "failed";
  }
}

export async function releaseProjectFiles(
  projectId: string,
  isReleased: (entry: ManagedFileEntry) => boolean,
  onRelease: (filePath: string) => void = () => {},
  manifestPath: string = getManifestPath()
): Promise<ReleaseResult> {
  return withManifestLock(manifestPath, async () => {
    const result: ReleaseResult = { deleted: 0, spared: 0, failed: [] };
    const kept: ManagedFileEntry[] = [];
    for (const entry of await readManifest(manifestPath)) {
      if (!isReleased(entry)) {
        kept.push(entry);
        continue;
      }
      const others = (entry.projectIds ?? []).filter((id) => id !== projectId);
      if (others.length > 0 && entry.lastWriter !== projectId) {
        kept.push({ ...entry, projectIds: others });
        continue;
      }

      const outcome = await removeIfUnchanged(entry);
      if (outcome !== "failed") onRelease(entry.path);
      if (outcome === "deleted") result.deleted++;
      if (outcome === "spared") result.spared++;
      if (outcome === "failed") {
        result.failed.push(entry.path);
        kept.push({ ...entry, projectIds: others, removalPending: true });
      } else if (others.length > 0) {
        kept.push({ ...entry, projectIds: others, lastWriter: undefined });
      }
    }
    await writeManifest(manifestPath, kept);
    return result;
  });
}

export function retryPendingRemovals(
  manifestPath: string = getManifestPath()
): Promise<{ deleted: number; spared: number; failed: number }> {
  return purgeManagedFilesFiltered(
    (_, entry) => entry.removalPending === true,
    manifestPath
  );
}

export async function purgeManagedFilesFiltered(
  shouldPurge: (filePath: string, entry: ManagedFileEntry) => boolean,
  manifestPath: string = getManifestPath()
): Promise<{ deleted: number; spared: number; failed: number }> {
  try {
    return await withManifestLock(manifestPath, async () => {
      const result = { deleted: 0, spared: 0, failed: 0 };
      const entries = await readManifest(manifestPath);
      const kept: ManagedFileEntry[] = [];
      for (const entry of entries) {
        if (!shouldPurge(entry.path, entry)) {
          kept.push(entry);
          continue;
        }
        const outcome = await removeIfUnchanged(entry);
        if (outcome === "deleted" || outcome === "missing") {
          if (outcome === "deleted") result.deleted++;
          continue;
        }
        result[outcome]++;
        kept.push(
          outcome === "failed" ? { ...entry, removalPending: true } : entry
        );
      }
      if (kept.length !== entries.length || result.failed > 0) {
        await writeManifest(manifestPath, kept).catch(() => {});
      }
      return result;
    });
  } catch {
    return { deleted: 0, spared: 0, failed: 1 };
  }
}

export async function purgeManagedFiles(
  manifestPath: string = getManifestPath()
): Promise<{ deleted: number; spared: number }> {
  let deleted = 0;
  let spared = 0;
  const entries = await readManifest(manifestPath);
  for (const entry of entries) {
    const outcome = await removeIfUnchanged(entry);
    if (outcome === "deleted") deleted++;
    if (outcome === "spared") spared++;
  }
  try {
    await fs.unlink(manifestPath);
  } catch {}
  return { deleted, spared };
}
