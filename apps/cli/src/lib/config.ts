import Conf from "conf";
import type { Account, CLIConfig, EndedSession, User } from "../types/index.js";
import {
  withConfigLock,
  withConfigLockSync,
  withRefreshLock,
} from "./config-lock.js";
import { normalizeOrgRole, type OrgRole } from "./roles.js";
import { clearRunCache } from "./variables-cache.js";

const DEFAULT_API_URL = "https://www.envpilot.dev";

// The apex redirects to www, and fetch drops the Authorization header on the way.
const HOST_CANONICALIZATION: Record<string, string> = {
  "envpilot.dev": "www.envpilot.dev",
};

export function normalizeApiUrl(raw: string): string {
  let value = raw.trim();
  if (!/^https?:\/\//i.test(value)) {
    value = `https://${value}`;
  }
  try {
    const parsed = new URL(value);
    const canonicalHost = HOST_CANONICALIZATION[parsed.hostname.toLowerCase()];
    if (canonicalHost) {
      parsed.hostname = canonicalHost;
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return value;
  }
}

const config = new Conf<CLIConfig>({
  projectName: "envpilot",
  ...(process.env.ENVPILOT_CONFIG_DIR
    ? { cwd: process.env.ENVPILOT_CONFIG_DIR }
    : {}),
  defaults: {
    apiUrl: DEFAULT_API_URL,
  },
});

export function migrateLegacyConfigData(data: CLIConfig): CLIConfig {
  const accounts: Record<string, Account> = { ...(data.accounts ?? {}) };
  const hasAccounts = Object.keys(accounts).length > 0;

  let activeAccountId = data.activeAccountId;

  if (!hasAccounts && data.accessToken) {
    const legacyUser = data.user;
    const id =
      legacyUser?.id ??
      (data.accessToken.length >= 8
        ? `legacy-${data.accessToken.slice(0, 8)}`
        : "default");
    const user: User = legacyUser ?? { id, email: `${id}@cli.local` };
    accounts[id] = {
      id,
      user,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      role: data.role,
      activeOrganizationId: data.activeOrganizationId,
      activeProjectId: data.activeProjectId,
    };
    activeAccountId = id;
  }

  const result: CLIConfig = { ...data, accounts, activeAccountId };
  delete result.accessToken;
  delete result.refreshToken;
  delete result.user;
  delete result.role;
  delete result.activeOrganizationId;
  delete result.activeProjectId;
  return result;
}

function migrateLegacyConfigUnlocked(): void {
  const data = config.store as CLIConfig;
  const hadLegacy =
    data.accessToken !== undefined ||
    data.refreshToken !== undefined ||
    data.user !== undefined ||
    data.role !== undefined ||
    data.activeOrganizationId !== undefined ||
    data.activeProjectId !== undefined;
  if (!hadLegacy) return;
  config.store = migrateLegacyConfigData(data);
}

export function migrateLegacyConfig(): void {
  withConfigLockSync(config.path, migrateLegacyConfigUnlocked);
}

function readAccounts(): Record<string, Account> {
  return config.get("accounts") ?? {};
}

function writeAccounts(accounts: Record<string, Account>): void {
  config.set("accounts", accounts);
}

export function listAccounts(): Account[] {
  migrateLegacyConfig();
  return Object.values(readAccounts());
}

export function getActiveAccount(): Account | undefined {
  migrateLegacyConfig();
  const id = config.get("activeAccountId");
  if (!id) return undefined;
  return readAccounts()[id];
}

export function getActiveAccountId(): string | undefined {
  migrateLegacyConfig();
  return config.get("activeAccountId");
}

export function setActiveAccount(id: string): boolean {
  const previous = withConfigLockSync(config.path, () => {
    const accounts = readAccounts();
    if (!accounts[id]) return undefined;
    const activeAccountId = config.get("activeAccountId");
    config.set("activeAccountId", id);
    return activeAccountId ?? null;
  });
  if (previous === undefined) return false;
  // Otherwise the next account is served this one's secrets from disk.
  if (previous !== id) {
    try {
      clearRunCache();
    } catch {}
  }
  return true;
}

export function getEndedSession(): EndedSession | undefined {
  return config.get("endedSession");
}

export function forgetEndedSession(): void {
  withConfigLockSync(config.path, () => config.delete("endedSession"));
}

/** Signing in again keeps the organization and project that were active. */
export function upsertAccount(account: Account): void {
  withConfigLockSync(config.path, () => {
    const accounts = readAccounts();
    const isFirst = Object.keys(accounts).length === 0;
    const ended = getEndedSession();
    accounts[account.id] = {
      ...(ended?.id === account.id ? ended : {}),
      ...accounts[account.id],
      ...account,
    };
    writeAccounts(accounts);
    config.delete("endedSession");
    if (isFirst) config.set("activeAccountId", account.id);
  });
}

export function removeAccount(id: string): {
  removedActive: boolean;
  newActiveId?: string;
} {
  return withConfigLockSync(config.path, () => {
    const accounts = readAccounts();
    if (!accounts[id]) return { removedActive: false };

    const wasActive = config.get("activeAccountId") === id;
    delete accounts[id];
    writeAccounts(accounts);

    let newActiveId: string | undefined;
    if (wasActive) {
      newActiveId = Object.keys(accounts)[0];
      if (newActiveId) {
        config.set("activeAccountId", newActiveId);
      } else {
        config.delete("activeAccountId");
      }
    }
    return { removedActive: wasActive, newActiveId };
  });
}

export function updateActiveAccount(patch: Partial<Account>): void {
  withConfigLockSync(config.path, () => {
    migrateLegacyConfigUnlocked();
    updateActiveAccountUnlocked(patch);
  });
}

function updateActiveAccountUnlocked(patch: Partial<Account>): void {
  const id = config.get("activeAccountId");
  if (!id) return;
  const accounts = readAccounts();
  const existing = accounts[id];
  if (!existing) return;
  accounts[id] = { ...existing, ...patch, id: existing.id };
  writeAccounts(accounts);
}

export function refreshExclusively<T>(
  accountId: string,
  refresh: (account: Account | undefined) => Promise<T>
): Promise<T> {
  return withRefreshLock(config.path, () => refresh(readAccounts()[accountId]));
}

export type AccountRefreshAttempt = {
  accountId: string;
  refreshToken: string;
};

export type AccountTokenWriteResult =
  | { kind: "updated"; account: Account }
  | { kind: "superseded"; account: Account }
  | { kind: "missing" };

export async function commitRefreshedTokens(
  attempt: AccountRefreshAttempt,
  tokens: { accessToken: string; refreshToken: string }
): Promise<AccountTokenWriteResult> {
  return withConfigLock(config.path, () => {
    migrateLegacyConfigUnlocked();
    const accounts = readAccounts();
    const current = accounts[attempt.accountId];
    if (!current) return { kind: "missing" };
    if (current.refreshToken !== attempt.refreshToken) {
      return { kind: "superseded", account: current };
    }

    const updated: Account = {
      ...current,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      renewedAt: Date.now(),
    };
    accounts[attempt.accountId] = updated;
    writeAccounts(accounts);
    return { kind: "updated", account: updated };
  });
}

export type AccountExpiryResult =
  | { kind: "expired" }
  | { kind: "superseded"; account: Account }
  | { kind: "missing" };

export async function expireAccountSession(
  attempt: AccountRefreshAttempt
): Promise<AccountExpiryResult> {
  const result = await withConfigLock(config.path, () => {
    migrateLegacyConfigUnlocked();
    const accounts = readAccounts();
    const current = accounts[attempt.accountId];
    if (!current) return { kind: "missing" } as const;
    if (current.refreshToken !== attempt.refreshToken) {
      return { kind: "superseded", account: current } as const;
    }

    delete accounts[attempt.accountId];
    writeAccounts(accounts);
    const wasActive = config.get("activeAccountId") === attempt.accountId;
    if (wasActive) {
      config.delete("activeAccountId");
      const {
        accessToken: _access,
        refreshToken: _refresh,
        sessionId: _session,
        ...ended
      } = current;
      config.set("endedSession", ended);
    }
    return { kind: "expired", wasActive } as const;
  });

  if (result.kind === "expired" && result.wasActive) {
    try {
      clearRunCache();
    } catch {}
  }
  return result.kind === "expired" ? { kind: "expired" } : result;
}

export function getConfig(): CLIConfig {
  const active = getActiveAccount();
  return {
    apiUrl: normalizeApiUrl(config.get("apiUrl") ?? DEFAULT_API_URL),
    accounts: readAccounts(),
    activeAccountId: config.get("activeAccountId"),
    accessToken: active?.accessToken,
    refreshToken: active?.refreshToken,
    activeProjectId: active?.activeProjectId,
    activeOrganizationId: active?.activeOrganizationId,
    user: active?.user,
    role: active?.role,
  };
}

export function setConfig(updates: Partial<CLIConfig>): void {
  withConfigLockSync(config.path, () => {
    const accountPatch: Partial<Account> = {};
    let hasAccountPatch = false;

    for (const [key, value] of Object.entries(updates)) {
      switch (key) {
        case "apiUrl":
        case "accounts":
        case "activeAccountId":
          if (value === undefined) {
            config.delete(key as keyof CLIConfig);
          } else {
            config.set(key as keyof CLIConfig, value);
          }
          break;
        case "accessToken":
        case "refreshToken":
        case "role":
        case "activeOrganizationId":
        case "activeProjectId":
        case "user":
          (accountPatch as Record<string, unknown>)[key] = value;
          hasAccountPatch = true;
          break;
        default:
          break;
      }
    }

    if (hasAccountPatch) updateActiveAccountUnlocked(accountPatch);
  });
}

export function getApiUrl(): string {
  const stored = config.get("apiUrl");
  const raw = stored ?? DEFAULT_API_URL;
  return normalizeApiUrl(raw);
}

export function setApiUrl(url: string): void {
  setConfig({ apiUrl: normalizeApiUrl(url) });
}

export function getAccessToken(): string | undefined {
  return getActiveAccount()?.accessToken;
}

export function getActiveProjectId(): string | undefined {
  return getActiveAccount()?.activeProjectId;
}

export function setActiveProjectId(projectId: string): void {
  updateActiveAccount({ activeProjectId: projectId });
}

export function getActiveOrganizationId(): string | undefined {
  return getActiveAccount()?.activeOrganizationId;
}

export function setActiveOrganizationId(organizationId: string): void {
  updateActiveAccount({ activeOrganizationId: organizationId });
}

export function getUser(): User | undefined {
  return getActiveAccount()?.user;
}

export function setUser(user: User): void {
  updateActiveAccount({ user });
}

export function getRole(): string | undefined {
  return getActiveAccount()?.role;
}

export function setRole(role: string): void {
  updateActiveAccount({ role });
}

export function getUnifiedRole(): OrgRole {
  return normalizeOrgRole(getActiveAccount()?.role);
}

export function setUnifiedRole(role: OrgRole): void {
  updateActiveAccount({ role });
}

export function isAuthenticated(): boolean {
  return getActiveAccount() !== undefined;
}

export function clearAuth(): { newActiveId?: string } {
  const id = getActiveAccountId();
  const result = id ? removeAccount(id) : { newActiveId: undefined };
  forgetEndedSession();
  try {
    clearRunCache();
  } catch {}
  return { newActiveId: result.newActiveId };
}

export function clearConfig(): void {
  withConfigLockSync(config.path, () => config.clear());
}

export function getConfigPath(): string {
  return config.path;
}
