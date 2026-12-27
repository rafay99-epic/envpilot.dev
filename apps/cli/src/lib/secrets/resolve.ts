import chalk from "chalk";
import { createAPIClient, type FingerprintCheck } from "../api.js";
import { isConnectivityError } from "../errors.js";
import { withSpinner, warning } from "../ui.js";
import {
  type CacheEntry,
  probeCache,
  writeCache,
  extendCacheFreshness,
  deleteCache,
  formatAge,
} from "../variables-cache.js";
import type { Variable } from "../../types/index.js";
import type { Problem, ForeignKey } from "./problems.js";

export interface ResolveOptions {
  projectId: string;
  projectName: string;
  environment: string;
  organizationId: string;
  useCache: boolean;
  ttlSeconds: number;
  quiet?: boolean;
}

export interface ResolvedSecrets {
  values: Map<string, string>;
  problems: Problem[];
  fromCache: boolean;
  cacheAge: string;
}

export async function resolveSecrets(
  options: ResolveOptions
): Promise<ResolvedSecrets> {
  const fetched = await loadVariables(options);

  const problems: Problem[] = [];
  if (fetched.decryptionFailures.length > 0) {
    problems.push({
      kind: "decrypt-failed",
      keys: fetched.decryptionFailures,
    });
  }
  if (fetched.truncatedAt !== undefined) {
    problems.push({ kind: "truncated", limit: fetched.truncatedAt });
  }
  if (fetched.scopeRestricted) {
    problems.push({ kind: "scope-restricted" });
  }
  if (fetched.foreignKeys.length > 0) {
    problems.push({ kind: "other-environments", keys: fetched.foreignKeys });
  }

  return {
    values: new Map(fetched.variables.map((v) => [v.key, v.value])),
    problems,
    fromCache: fetched.fromCache,
    cacheAge: fetched.cacheAge,
  };
}

interface LoadResult {
  variables: Variable[];
  decryptionFailures: string[];
  scopeRestricted: boolean;
  truncatedAt: number | undefined;
  foreignKeys: ForeignKey[];
  fromCache: boolean;
  cacheAge: string;
}

async function loadVariables(options: ResolveOptions): Promise<LoadResult> {
  const { projectId, environment, organizationId } = options;

  if (!options.useCache) {
    const survey = await surveyQuietly(options);
    const fresh = await fetchFresh(options);
    const foreignKeys = survey?.otherEnvKeys ?? [];
    persist(options, fresh, survey?.fingerprint, foreignKeys);
    return { ...fresh, foreignKeys, fromCache: false, cacheAge: "" };
  }

  const probe = probeCache(
    projectId,
    environment,
    organizationId,
    options.ttlSeconds
  );

  if (probe.hit && probe.fresh) {
    return fromCacheEntry(probe.entry);
  }

  try {
    const check = await createAPIClient().checkFingerprint(
      projectId,
      environment,
      organizationId
    );

    if (probe.hit && check.fingerprint === probe.entry.fingerprint) {
      extendCacheFreshness(projectId, environment, organizationId);
      return {
        ...fromCacheEntry(probe.entry),
        foreignKeys: check.otherEnvKeys,
      };
    }

    const fresh = await fetchFresh(
      options,
      probe.hit ? "Secrets updated, refreshing" : "Loading"
    );
    persist(options, fresh, check.fingerprint, check.otherEnvKeys);
    return {
      ...fresh,
      foreignKeys: check.otherEnvKeys,
      fromCache: false,
      cacheAge: "",
    };
  } catch (err) {
    // Offline may serve the cache. A denial must not: a removed user would keep
    // getting secrets from disk.
    if (probe.hit && isConnectivityError(err)) {
      if (!options.quiet) {
        warning(
          `Using offline cache (age ${formatAge(probe.entry.fetchedAt)}) — could not reach the server to verify freshness.`
        );
      }
      return fromCacheEntry(probe.entry);
    }
    deleteCache(projectId, environment, organizationId);
    throw err;
  }
}

type FreshFetch = Omit<LoadResult, "foreignKeys" | "fromCache" | "cacheAge">;

async function fetchFresh(
  options: ResolveOptions,
  labelPrefix = "Loading"
): Promise<FreshFetch> {
  const { projectId, projectName, environment, organizationId } = options;
  const api = createAPIClient();
  const call = () => api.listVariables(projectId, environment, organizationId);

  const result = options.quiet
    ? await call()
    : await withSpinner(
        `${labelPrefix} ${chalk.bold(environment)} secrets for ${chalk.bold(projectName || projectId)}...`,
        call
      );

  return {
    variables: result.variables,
    decryptionFailures: result.decryptionFailures,
    scopeRestricted: result.meta?.scopeRestricted ?? false,
    truncatedAt: result.truncatedAt,
  };
}

async function surveyQuietly(
  options: ResolveOptions
): Promise<FingerprintCheck | undefined> {
  try {
    return await createAPIClient().checkFingerprint(
      options.projectId,
      options.environment,
      options.organizationId
    );
  } catch {
    return undefined;
  }
}

/** An incomplete set is stored without the server's fingerprint, or the next run would trust it. */
function persist(
  options: ResolveOptions,
  fetched: FreshFetch,
  serverFingerprint: string | undefined,
  foreignKeys: ForeignKey[]
): void {
  const complete =
    fetched.decryptionFailures.length === 0 &&
    fetched.truncatedAt === undefined;
  writeCache(
    options.projectId,
    options.environment,
    options.organizationId,
    fetched.variables,
    complete ? serverFingerprint : undefined,
    {
      decryptionFailures: fetched.decryptionFailures,
      scopeRestricted: fetched.scopeRestricted,
      truncatedAt: fetched.truncatedAt,
      foreignKeys,
    }
  );
}

function fromCacheEntry(entry: CacheEntry): LoadResult {
  return {
    variables: entry.variables,
    decryptionFailures: entry.decryptionFailures ?? [],
    scopeRestricted: entry.scopeRestricted ?? false,
    truncatedAt: entry.truncatedAt,
    foreignKeys: entry.foreignKeys ?? [],
    fromCache: true,
    cacheAge: formatAge(entry.fetchedAt),
  };
}
