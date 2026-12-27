import chalk from "chalk";
import Conf from "conf";
import { CLI_VERSION } from "./cli-version.js";
import { getApiUrl } from "./config.js";
import { updateCommand } from "./self.js";

const CHECK_INTERVAL = 60 * 60 * 1000;

interface VersionCacheShape {
  lastVersionCheck?: number;
  latest?: string;
  min?: string;
}

let _cache: Conf<VersionCacheShape> | null = null;
function getCache(): Conf<VersionCacheShape> {
  if (!_cache) {
    _cache = new Conf<VersionCacheShape>({
      projectName: "envpilot",
      configName: "version-cache",
      cwd: process.env.ENVPILOT_CONFIG_DIR,
    });
  }
  return _cache;
}

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export interface VersionVerdict {
  blocked: boolean;
  updateAvailable: string | null;
}

export function evaluateVersion(
  current: string,
  latest: string | undefined,
  min: string | undefined
): VersionVerdict {
  const blocked = !!min && compareVersions(current, min) < 0;
  const updateAvailable =
    !!latest && compareVersions(current, latest) < 0 ? latest : null;
  return { blocked, updateAvailable };
}

interface VersionInfo {
  cli?: string;
  minCli?: string;
}

async function fetchVersionInfo(): Promise<VersionInfo | null> {
  // Unref'd, so a finished command does not wait for it.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  timer.unref?.();
  try {
    const res = await fetch(`${getApiUrl()}/api/version`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as VersionInfo;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    // An answer left unread keeps the process running.
    controller.abort();
  }
}

function printHardBlock(min: string, latest: string | undefined): void {
  const target = latest && compareVersions(latest, min) >= 0 ? latest : min;
  console.error();
  console.error(chalk.red("  ✖ This CLI version is no longer supported."));
  console.error(
    chalk.dim(`    You have ${CLI_VERSION}; ${min} or newer is required.`)
  );
  console.error(
    chalk.dim("    Update with"),
    chalk.cyan(updateCommand()),
    chalk.dim(`(→ ${target})`)
  );
  console.error();
}

function printUpdateAvailable(latest: string): void {
  console.error();
  console.error(
    chalk.yellow("  Update available:"),
    chalk.dim(CLI_VERSION),
    chalk.yellow("→"),
    chalk.green(latest)
  );
  console.error(
    chalk.dim("  Run"),
    chalk.cyan(updateCommand()),
    chalk.dim("to update")
  );
  console.error();
}

async function refreshCache(cache: Conf<VersionCacheShape>): Promise<void> {
  try {
    const info = await fetchVersionInfo();
    if (!info) return;
    if (info.cli) cache.set("latest", info.cli);
    if (info.minCli) cache.set("min", info.minCli);
  } catch {}
}

export async function enforceVersion(): Promise<boolean> {
  try {
    const cache = getCache();
    const now = Date.now();
    const lastCheck = cache.get("lastVersionCheck") ?? 0;
    const hasData = cache.get("min") != null || cache.get("latest") != null;
    const stale = now - lastCheck >= CHECK_INTERVAL;

    if (stale) {
      cache.set("lastVersionCheck", now);
      if (hasData) {
        void refreshCache(cache);
      } else {
        await refreshCache(cache);
      }
    }

    const latest = cache.get("latest");
    const min = cache.get("min");
    const { blocked, updateAvailable } = evaluateVersion(
      CLI_VERSION,
      latest,
      min
    );

    if (blocked) {
      printHardBlock(min as string, latest);
      return true;
    }
    if (updateAvailable) {
      printUpdateAvailable(updateAvailable);
    }
    return false;
  } catch {
    return false;
  }
}
