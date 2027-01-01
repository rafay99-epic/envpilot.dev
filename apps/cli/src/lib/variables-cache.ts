import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
  statSync,
} from "node:fs";
import { join, dirname } from "node:path";
import type { Variable } from "../types/index.js";
import { getConfigPath, getApiUrl, getActiveAccountId } from "./config.js";

export interface CacheEntry {
  variables: Variable[];
  fetchedAt: number;
  firstFetchedAt?: number;
  projectId: string;
  environment: string;
  organizationId: string;
  apiUrl: string;
  fingerprint?: string;
  decryptionFailures?: string[];
  scopeRestricted?: boolean;
  truncatedAt?: number;
  foreignKeys?: Array<{ key: string; environments: string[] }>;
}

export const HARD_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export type CacheResult =
  | { hit: true; fresh: true; entry: CacheEntry }
  | { hit: true; fresh: false; entry: CacheEntry }
  | { hit: false };

function getCacheDir(): string {
  return join(dirname(getConfigPath()), "run-cache");
}

function getCacheKey(
  projectId: string,
  environment: string,
  organizationId: string
): string {
  const accountId = getActiveAccountId() ?? "anonymous";
  return createHash("sha256")
    .update(`${projectId}:${environment}:${organizationId}:${accountId}`)
    .digest("hex")
    .slice(0, 20);
}

function getCachePath(key: string): string {
  return join(getCacheDir(), `${key}.json`);
}

export function computeFingerprint(variables: Variable[]): string {
  // Changing this makes every cached entry look stale.
  return createHash("sha256")
    .update(
      variables
        .map((v) => `${v._id}:${v.version}:${v.updatedAt}`)
        .sort()
        .join("|")
    )
    .digest("hex")
    .slice(0, 16);
}

export function readCache(
  projectId: string,
  environment: string,
  organizationId: string
): CacheEntry | null {
  try {
    const key = getCacheKey(projectId, environment, organizationId);
    const path = getCachePath(key);
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, "utf-8");
    const entry = JSON.parse(raw) as CacheEntry;
    if (entry.apiUrl !== getApiUrl()) return null;
    if (!isWithinHardMaxAge(entry)) {
      try {
        unlinkSync(path);
      } catch {}
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export function probeCache(
  projectId: string,
  environment: string,
  organizationId: string,
  ttlSeconds: number
): CacheResult {
  const entry = readCache(projectId, environment, organizationId);
  if (!entry) return { hit: false };
  const fresh = isFresh(entry, ttlSeconds);
  return { hit: true, fresh, entry };
}

export function writeCache(
  projectId: string,
  environment: string,
  organizationId: string,
  variables: Variable[],
  serverFingerprint?: string,
  meta?: {
    decryptionFailures?: string[];
    scopeRestricted?: boolean;
    truncatedAt?: number;
    foreignKeys?: Array<{ key: string; environments: string[] }>;
  }
): void {
  try {
    const cacheDir = getCacheDir();
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const key = getCacheKey(projectId, environment, organizationId);
    const path = getCachePath(key);
    const now = Date.now();
    const entry: CacheEntry = {
      variables,
      fetchedAt: now,
      firstFetchedAt: now,
      projectId,
      environment,
      organizationId,
      apiUrl: getApiUrl(),
      fingerprint: serverFingerprint ?? computeFingerprint(variables),
      ...(meta?.decryptionFailures?.length
        ? { decryptionFailures: meta.decryptionFailures }
        : {}),
      ...(meta?.scopeRestricted ? { scopeRestricted: true } : {}),
      ...(meta?.truncatedAt !== undefined
        ? { truncatedAt: meta.truncatedAt }
        : {}),
      ...(meta?.foreignKeys?.length ? { foreignKeys: meta.foreignKeys } : {}),
    };
    writeFileSync(path, JSON.stringify(entry, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
  } catch {}
}

export function extendCacheFreshness(
  projectId: string,
  environment: string,
  organizationId: string
): void {
  try {
    const key = getCacheKey(projectId, environment, organizationId);
    const path = getCachePath(key);
    if (!existsSync(path)) return;
    const raw = readFileSync(path, "utf-8");
    const entry = JSON.parse(raw) as CacheEntry;
    if (!isWithinHardMaxAge(entry)) return;
    if (entry.firstFetchedAt === undefined)
      entry.firstFetchedAt = entry.fetchedAt;
    entry.fetchedAt = Date.now();
    writeFileSync(path, JSON.stringify(entry, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
  } catch {}
}

export function deleteCache(
  projectId: string,
  environment: string,
  organizationId: string
): void {
  try {
    const key = getCacheKey(projectId, environment, organizationId);
    const path = getCachePath(key);
    if (existsSync(path)) unlinkSync(path);
  } catch {}
}

export function clearAllCache(): number {
  let count = 0;
  try {
    const dir = getCacheDir();
    if (!existsSync(dir)) return 0;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        unlinkSync(join(dir, file));
        count++;
      } catch {}
    }
  } catch {}
  return count;
}

export function clearRunCache(): number {
  const removed = clearAllCache();
  try {
    const dir = getCacheDir();
    if (existsSync(dir) && readdirSync(dir).length === 0) {
      rmdirSync(dir);
    }
  } catch {}
  return removed;
}

export function getCacheStats(): {
  count: number;
  dir: string;
  sizeBytes: number;
} {
  const dir = getCacheDir();
  let count = 0;
  let sizeBytes = 0;
  try {
    if (existsSync(dir)) {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith(".json")) continue;
        try {
          sizeBytes += statSync(join(dir, file)).size;
          count++;
        } catch {}
      }
    }
  } catch {}
  return { count, dir, sizeBytes };
}

export function isFresh(entry: CacheEntry, ttlSeconds: number): boolean {
  return Date.now() - entry.fetchedAt < ttlSeconds * 1000;
}

export function isWithinHardMaxAge(entry: CacheEntry): boolean {
  const anchor = entry.firstFetchedAt ?? entry.fetchedAt;
  return Date.now() - anchor < HARD_MAX_AGE_MS;
}

export function formatAge(fetchedAt: number): string {
  const ageSec = Math.floor((Date.now() - fetchedAt) / 1000);
  if (ageSec < 60) return `${ageSec}s ago`;
  const ageMin = Math.floor(ageSec / 60);
  if (ageMin < 60) return `${ageMin}m ago`;
  const ageHours = Math.floor(ageMin / 60);
  if (ageHours < 48) return `${ageHours}h ago`;
  return `${Math.floor(ageHours / 24)} days ago`;
}
