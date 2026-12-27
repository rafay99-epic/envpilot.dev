import { lock, lockSync } from "proper-lockfile";
import { AsyncLocalStorage } from "node:async_hooks";
import { statSync, writeFileSync } from "node:fs";
import { CLIError } from "./errors.js";

const lockOptions = {
  realpath: false,
  stale: 10_000,
  update: 2_000,
} as const;

const asyncLockOptions = {
  ...lockOptions,
  retries: {
    retries: 20,
    factor: 1.2,
    minTimeout: 25,
    maxTimeout: 100,
    randomize: true,
  },
} as const;
const configLockScope = new AsyncLocalStorage<boolean>();

/** Counts as offline, so saved secrets are used rather than deleted. */
const REFRESH_OFFLINE = "SESSION_REFRESH_OFFLINE";
const refreshOffline = (): CLIError =>
  new CLIError(
    "Could not reach WorkOS to refresh the session. Try again.",
    REFRESH_OFFLINE
  );

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

function assertConfigLockNotHeld(): void {
  if (configLockScope.getStore()) {
    throw new Error("Config lock cannot be acquired recursively.");
  }
}

function sleepSync(timeout: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, timeout);
}

export async function withConfigLock<T>(
  configPath: string,
  work: () => T | Promise<T>
): Promise<T> {
  assertConfigLockNotHeld();
  const release = await lock(configPath, asyncLockOptions);

  try {
    return await configLockScope.run(true, work);
  } finally {
    await release();
  }
}

/**
 * One token refresh at a time across every running CLI. WorkOS accepts a
 * refresh token once, so a second process sending the same one is refused and
 * would sign the user out.
 */
export async function withRefreshLock<T>(
  configPath: string,
  work: () => Promise<T>
): Promise<T> {
  const failure = `${configPath}.refresh-failed`;
  const askedAt = Date.now();
  let release: () => Promise<void>;
  try {
    release = await lock(`${configPath}.refresh`, {
      ...lockOptions,
      retries: { retries: 150, factor: 1, minTimeout: 100, randomize: true },
    });
  } catch (error) {
    throw hasCode(error, "ELOCKED") ? refreshOffline() : error;
  }

  try {
    // Whoever waited through a failed attempt shares it: trying again one by
    // one would keep the last of them waiting for minutes.
    const failedAt = statSync(failure, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (failedAt >= askedAt) throw refreshOffline();
    return await work();
  } catch (error) {
    if (hasCode(error, REFRESH_OFFLINE)) writeFileSync(failure, "");
    throw error;
  } finally {
    await release();
  }
}

export function withConfigLockSync<T>(configPath: string, work: () => T): T {
  assertConfigLockNotHeld();
  for (let attempt = 0; ; attempt++) {
    try {
      const release = lockSync(configPath, lockOptions);
      try {
        return configLockScope.run(true, work);
      } finally {
        release();
      }
    } catch (error) {
      if (
        attempt >= 20 ||
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ELOCKED"
      ) {
        throw error;
      }
      const timeout = Math.min(25 * 1.2 ** attempt, 100);
      sleepSync(timeout);
    }
  }
}
