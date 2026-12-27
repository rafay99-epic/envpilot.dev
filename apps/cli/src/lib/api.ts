// Convex-first API client.
//
// Stage 2 cutover: the CLI now authenticates with real WorkOS AuthKit JWTs and
// talks DIRECTLY to Convex for all non-vault data (organizations, projects,
// variable metadata, variable requests, tier/usage). The ONLY calls that still
// go over HTTP to the Next.js app are the WorkOS-Vault crypto paths — reading
// decrypted secret VALUES and writing (encrypting) them — because those need
// the server-side WORKOS_API_KEY. Those requests now carry a
// `Authorization: Bearer <WorkOS JWT>` header instead of the old cliTokens
// bearer.
//
// Auth freshness: WorkOS access tokens live 5 minutes. Every Convex call and
// every vault request first runs ensureFreshAccessToken(), which decodes the
// stored token's `exp` and refreshes (rotating the refresh token) when it is
// expired or within 60s of expiring, persisting the result to the active
// account.

import { ConvexHttpClient } from "convex/browser";
import {
  makeFunctionReference,
  type FunctionReference,
  type FunctionReturnType,
  type OptionalRestArgs,
} from "convex/server";
import { CONVEX_URL } from "./env.js";
import {
  commitRefreshedTokens,
  expireAccountSession,
  getActiveAccount,
  refreshExclusively,
  type AccountRefreshAttempt,
} from "./config.js";
import { isTokenExpiring } from "./jwt.js";
import { refreshAccessToken } from "./workos.js";
import { computeFingerprint } from "./variables-cache.js";
import { normalizeOrgRole } from "./roles.js";
import type {
  Organization,
  Project,
  Variable,
  VariablesMeta,
  User,
  UsageInfo,
  VariableRequest,
  VariableRequestStatus,
  Account,
} from "../types/index.js";
import type { CreateVariableRequestBody } from "./variable-requests.js";

// ============================================================================
// Errors
// ============================================================================

/**
 * Custom error class for API errors. `statusCode` is preserved so callers can
 * branch on it (e.g. `request.ts` treats a 403 from createVariableRequest as
 * "not allowed to create — submit a request instead").
 */
export class APIError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code?: string
  ) {
    super(message);
    this.name = "APIError";
  }
}

// ============================================================================
// Auth: fresh WorkOS access token
// ============================================================================

const refreshesInFlight = new Map<string, Promise<string>>();

function expiredSessionError(): APIError {
  return new APIError(
    "Your session has expired. Run `envpilot login`.",
    401,
    "SESSION_EXPIRED"
  );
}

function nextRefreshAttempt(account: Account): AccountRefreshAttempt {
  if (!account.refreshToken) throw expiredSessionError();
  return { accountId: account.id, refreshToken: account.refreshToken };
}

async function refreshAccount(account: Account): Promise<string> {
  let attempt = nextRefreshAttempt(account);

  for (let supersedeAttempt = 0; supersedeAttempt < 2; supersedeAttempt++) {
    const outcome = await refreshAccessToken(attempt.refreshToken);
    if (outcome.kind === "transient") {
      // Unreachable WorkOS is this machine's network, not a bug, so it gets
      // its own code and is not reported. Other transient causes are.
      const offline =
        outcome.cause === "timeout" || outcome.cause === "network";
      throw new APIError(
        outcome.message,
        0,
        offline ? "SESSION_REFRESH_OFFLINE" : "SESSION_REFRESH_RETRY"
      );
    }

    if (outcome.kind === "success") {
      const write = await commitRefreshedTokens(attempt, {
        accessToken: outcome.accessToken,
        refreshToken: outcome.refreshToken,
      });
      if (write.kind === "updated") return write.account.accessToken;
      if (write.kind === "missing") throw expiredSessionError();
      const accessToken = write.account.accessToken;
      if (!isTokenExpiring(accessToken)) return accessToken;
      attempt = nextRefreshAttempt(write.account);
      continue;
    }

    const expiry = await expireAccountSession(attempt);
    if (expiry.kind === "expired" || expiry.kind === "missing") {
      throw expiredSessionError();
    }
    const accessToken = expiry.account.accessToken;
    if (!isTokenExpiring(accessToken)) return accessToken;
    attempt = nextRefreshAttempt(expiry.account);
  }

  throw new APIError(
    "Your session changed while it was refreshing. Run the command again.",
    0,
    "SESSION_REFRESH_RETRY"
  );
}

export async function ensureFreshAccessToken(): Promise<string> {
  const account = getActiveAccount();
  if (!account?.accessToken) {
    throw new APIError(
      "You are not logged in. Run `envpilot login`.",
      401,
      "NOT_AUTHENTICATED"
    );
  }

  return ensureFreshAccessTokenForAccount(account);
}

async function ensureFreshAccessTokenForAccount(
  account: Account
): Promise<string> {
  if (!isTokenExpiring(account.accessToken)) {
    return account.accessToken;
  }

  const existing = refreshesInFlight.get(account.id);
  if (existing) return existing;

  const refresh = refreshExclusively(account.id, async (current) => {
    if (!current) throw expiredSessionError();
    return isTokenExpiring(current.accessToken)
      ? refreshAccount(current)
      : current.accessToken;
  }).finally(() => {
    if (refreshesInFlight.get(account.id) === refresh) {
      refreshesInFlight.delete(account.id);
    }
  });
  refreshesInFlight.set(account.id, refresh);
  return refresh;
}

/**
 * Resolves once no token refresh is running. WorkOS replaces the refresh token
 * each time, so exiting before the new one is saved would sign the user out.
 */
export async function refreshesSettled(): Promise<void> {
  // Work still running can start another one while this waits.
  while (refreshesInFlight.size > 0) {
    await Promise.allSettled(refreshesInFlight.values());
  }
}

// ============================================================================
// Convex client + function references
// ============================================================================

/**
 * Build a ConvexHttpClient authed with a freshly-minted WorkOS JWT.
 *
 * NOTE: ConvexHttpClient.setAuth takes a token STRING (unlike the reactive
 * client's fetcher), so we resolve the fresh token up front and set it. Every
 * call therefore carries a non-expired JWT.
 */
export async function getConvexClient(): Promise<ConvexHttpClient> {
  if (!CONVEX_URL) {
    throw new APIError(
      "This CLI build has no Convex URL embedded. Rebuild with NEXT_PUBLIC_CONVEX_URL set.",
      0,
      "NOT_CONFIGURED"
    );
  }
  const token = await ensureFreshAccessToken();
  return authedClient(token);
}

/** Long enough for a full decrypt or an 8 MB upload. */
const REQUEST_TIMEOUT_MS = 60_000;

function authedClient(token: string): ConvexHttpClient {
  const client = new ConvexHttpClient(CONVEX_URL, {
    fetch: async (input, init) => {
      try {
        const response = await fetch(input, {
          ...init,
          signal: AbortSignal.timeout(
            Number(process.env.ENVPILOT_TIMEOUT_MS) || REQUEST_TIMEOUT_MS
          ),
        });
        // Read here, so the limit also covers an answer that stops halfway.
        return new Response(await response.arrayBuffer(), response);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") {
          throw error;
        }
        throw new APIError(
          "Envpilot did not answer in time. If you were changing something, check whether it went through before trying again.",
          0,
          "TIMEOUT"
        );
      }
    },
  });
  client.setAuth(token);
  return client;
}

async function getConvexClientForAccount(
  account: Account
): Promise<ConvexHttpClient> {
  if (!CONVEX_URL) {
    throw new APIError(
      "This CLI build has no Convex URL embedded. Rebuild with NEXT_PUBLIC_CONVEX_URL set.",
      0,
      "NOT_CONFIGURED"
    );
  }
  const token = await ensureFreshAccessTokenForAccount(account);
  return authedClient(token);
}

// String-based function references decouple the shipped CLI from
// convex/_generated (which references the whole backend and may not be
// generated at CLI build time). Args/returns are typed here against the
// confirmed contract.

type OrgRow = {
  _id: string;
  name: string;
  slug: string;
  role?: string;
  description?: string;
  logoUrl?: string;
};
type ProjectRow = {
  _id: string;
  name: string;
  slug: string;
  organizationId: string;
  description?: string;
  icon?: string;
  color?: string;
};
type MembershipRow = { role: string } | null;
type HiddenByScopeRow = { scope: string[] | null; hiddenKeys: string[] };
type VariableAccessRow = {
  _id: string;
  key: string;
  environments: string[];
  version?: number;
  updatedAt?: number;
  hasAccess: boolean;
};
type ResolvedFeatures = {
  tierName: string;
  features: Record<
    string,
    { value: boolean | number | null; valueType: string }
  >;
} | null;
type OrganizationUsage = {
  tier: "free" | "pro";
  usage: UsageInfo["usage"];
} | null;

// Direct-to-Convex value read/write (Stage 3, Phase 2) — replaces the deleted
// /api/cli/variables{,/bulk} and /api/cli/variable-requests vault routes.
type PulledVariableRow = {
  _id: string;
  key: string;
  value: string;
  description?: string;
  environments: string[];
  projectId: string;
  isSensitive: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  access: "read" | "write";
};
/** Metadata row from features/files/queries:list. Never contains content. */
export type SecretFileRow = {
  _id: string;
  name: string;
  path: string;
  mode: string;
  contentType?: string;
  size: number;
  sha256: string;
  digestSalt: string;
  description?: string;
  environments: string[];
  projectId: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  access: "read" | "write";
};

/** One decrypted file. Content is base64. */
export type SecretFileContent = {
  name: string;
  path: string;
  mode: string;
  size: number;
  sha256: string;
  contentType?: string;
  content: string;
};

type PullMeta = {
  role: "admin" | "team_lead" | "member";
  projectRole: "manager" | "developer" | "viewer" | null;
  unifiedRole: string;
  assigned: boolean;
  grantOnly: boolean;
  environmentScope: string[] | null;
  hasWriteAccess: boolean;
  scopeRestricted: boolean;
  decryptionFailures?: string[];
  /**
   * The server's row cap when the read was capped. Absent on deployments
   * predating truncation reporting, which is indistinguishable from "not
   * truncated" — that is the pre-existing behaviour, not a regression.
   */
  truncatedAt?: number;
  /** Resolved capability map (additive; absent on older deployments). */
  capabilities?: Record<string, boolean>;
};
type PullValuesResult = { variables: PulledVariableRow[]; meta: PullMeta };

/** Result of the metadata-only fingerprint check used by `run`. */
export interface FingerprintCheck {
  fingerprint: string;
  /** Accessible variables in the project across ALL environments. */
  totalAccessible: number;
  /** Accessible variables matching the requested environment. */
  matchingCount: number;
  /** Accessible variables that exist only in other environments. */
  otherEnvKeys: Array<{ key: string; environments: string[] }>;
}
export type PushBulkResult = {
  created: number;
  updated: number;
  deleted: number;
  total: number;
  skipped?: number;
  deniedKeys?: string[];
  /** One entry per key proposed instead of written (protected environment). */
  requested?: Array<{ key: string; requestId: string }>;
};
type PushVariableInput = {
  key: string;
  value: string;
  description?: string;
  isSensitive?: boolean;
};

/** Result of a single create/update-with-value action: a direct write, or a
 * filed proposal when the target environment is protected. */
type ValueWriteResult =
  { _id: string } | { requested: true; requestId: string };

export type ChangeRequestStatus =
  "pending" | "applied" | "rejected" | "canceled" | "expired";
export type ChangeRequestKind =
  "create" | "update" | "delete" | "restore" | "rollback";
/** Row shape returned by changeRequests/queries:listForProject. */
export type ChangeRequestRow = {
  _id: string;
  resourceType: "variable" | "account" | "file";
  kind: ChangeRequestKind;
  label: string;
  environments: string[];
  status: ChangeRequestStatus;
  reason?: string;
  createdAt: number;
  requester: { _id: string; name?: string; email: string } | null;
};

const fnRef = makeFunctionReference;

const refs = {
  listOrganizations: fnRef<"query", Record<string, never>, OrgRow[]>(
    "features/organizations/queries:listForUser"
  ),
  getMembership: fnRef<"query", { organizationId: string }, MembershipRow>(
    "features/organizations/queries:getMembership"
  ),
  listProjectsWithStats: fnRef<
    "query",
    { organizationId: string },
    ProjectRow[]
  >("features/projects/queries:listWithStats"),
  getProject: fnRef<"query", { projectId: string }, ProjectRow | null>(
    "features/projects/queries:getById"
  ),
  createProject: fnRef<
    "mutation",
    {
      organizationId: string;
      name: string;
      slug?: string;
      description?: string;
    },
    string
  >("features/projects/mutations:create"),
  listVariablesWithAccess: fnRef<
    "query",
    { projectId: string; limit?: number },
    VariableAccessRow[]
  >("features/variables/queries:listWithAccess"),
  hiddenByScope: fnRef<"query", { projectId: string }, HiddenByScopeRow>(
    "features/variables/queries:hiddenByScope"
  ),
  listVariableRequests: fnRef<
    "query",
    { projectId: string; status?: VariableRequestStatus },
    VariableRequest[]
  >("features/variables/requests/queries:listForProject"),
  getResolvedFeatures: fnRef<
    "query",
    { organizationId: string },
    ResolvedFeatures
  >("features/featureRegistry/queries:getResolvedFeatures"),
  getResolvedFeaturesBatch: fnRef<
    "query",
    { organizationIds: string[] },
    ResolvedFeatures[]
  >("features/featureRegistry/queries:getResolvedFeaturesBatch"),
  getOrganizationUsage: fnRef<
    "query",
    { organizationId: string },
    OrganizationUsage
  >("features/billing/tierLimits:getOrganizationUsage"),
  isEnforcementEnabled: fnRef<"query", Record<string, never>, boolean>(
    "features/billing/tierLimits:isEnforcementEnabled"
  ),
  deviceSessionRecord: fnRef<
    "mutation",
    { deviceName: string; clientType: "cli" | "extension"; sessionId: string },
    unknown
  >("features/users/deviceSessions:record"),
  deviceSessionRevoke: fnRef<"mutation", { sessionId: string }, unknown>(
    "features/users/deviceSessions:revoke"
  ),
  pullValues: fnRef<
    "action",
    { projectId: string; environment?: string; metadataOnly?: boolean },
    PullValuesResult
  >("features/variables/values:pullValues"),
  listFiles: fnRef<
    "query",
    { projectId: string; environment?: string },
    SecretFileRow[]
  >("features/files/queries:list"),
  getFileContent: fnRef<
    "action",
    { fileId: string; source?: string },
    SecretFileContent
  >("features/files/values:getFileContent"),
  uploadFile: fnRef<
    "action",
    {
      projectId: string;
      name: string;
      path: string;
      content: string;
      mode?: string;
      contentType?: string;
      description?: string;
      environments: string[];
      replaceFileId?: string;
      request?: boolean;
      override?: boolean;
    },
    | { fileId: string; size: number; sha256: string }
    | { requested: true; requestId: string }
  >("features/files/values:uploadFile"),
  removeFile: fnRef<"mutation", { fileId: string }, string>(
    "features/files/mutations:remove"
  ),
  detachFileEnvironment: fnRef<
    "mutation",
    { fileId: string; environment: string },
    { remaining: string[] }
  >("features/files/mutations:detachEnvironment"),
  pushBulk: fnRef<
    "action",
    {
      projectId: string;
      environment: string;
      variables: PushVariableInput[];
      mode?: "merge" | "replace";
      request?: boolean;
    },
    PushBulkResult
  >("features/variables/values:pushBulk"),
  createWithValue: fnRef<
    "action",
    {
      projectId: string;
      key: string;
      value: string;
      environments: string[];
      isSensitive?: boolean;
      description?: string;
      source?: "cli";
    },
    ValueWriteResult
  >("features/variables/values:createWithValue"),
  updateWithValue: fnRef<
    "action",
    {
      variableId: string;
      value?: string;
      description?: string;
      environments?: string[];
      isSensitive?: boolean;
      source?: "cli";
    },
    ValueWriteResult
  >("features/variables/values:updateWithValue"),
  createVariableChange: fnRef<
    "action",
    {
      projectId: string;
      kind: ChangeRequestKind;
      variableId?: string;
      key?: string;
      value?: string;
      description?: string;
      environments?: string[];
      isSensitive?: boolean;
      targetVersion?: number;
      reason?: string;
      source: "cli";
    },
    { requestId: string }
  >("features/changeRequests/actions:createVariableChange"),
  createChangeRequest: fnRef<
    "mutation",
    {
      projectId: string;
      resourceType: "variable" | "account" | "file";
      kind: ChangeRequestKind;
      targetId?: string;
      environments: string[];
      payload: string;
      label: string;
      reason?: string;
      source: "cli";
    },
    string
  >("features/changeRequests/mutations:create"),
  listChangeRequests: fnRef<
    "query",
    { projectId: string; status?: ChangeRequestStatus },
    ChangeRequestRow[]
  >("features/changeRequests/queries:listForProject"),
  getChangeRequest: fnRef<"query", { requestId: string }, ChangeRequestRow>(
    "features/changeRequests/queries:getForReview"
  ),
  reviewChangeRequest: fnRef<
    "mutation",
    {
      requestId: string;
      decision: "approve" | "reject";
      reason?: string;
    },
    "applied" | "rejected"
  >("features/changeRequests/mutations:review"),
  cancelChangeRequestRef: fnRef<"mutation", { requestId: string }, string>(
    "features/changeRequests/mutations:cancel"
  ),
  createVariableRequest: fnRef<
    "action",
    {
      projectId: string;
      key: string;
      value: string;
      environments: string[];
      isSensitive?: boolean;
      description?: string;
    },
    VariableRequest
  >("features/variables/requests/actions:createWithValue"),
  reviewRequest: fnRef<
    "mutation",
    {
      requestId: string;
      action: "approve" | "reject";
      reviewReason?: string;
    },
    unknown
  >("features/variables/requests/mutations:review"),
  approveRequestWithValue: fnRef<
    "action",
    { requestId: string; value: string; reviewReason?: string },
    unknown
  >("features/variables/requests/actions:approveWithValue"),
  cancelRequest: fnRef<"mutation", { requestId: string }, unknown>(
    "features/variables/requests/mutations:cancel"
  ),
  removeVariable: fnRef<"mutation", { variableId: string }, unknown>(
    "features/variables/mutations:remove"
  ),
  removeVariableFromEnvironment: fnRef<
    "mutation",
    { variableId: string; environment: string },
    unknown
  >("features/variables/mutations:removeFromEnvironment"),
  resolveProjectRoles: fnRef<
    "query",
    { projectId: string },
    {
      role: string;
      assigned: boolean;
      grantOnly: boolean;
      environmentScope: string[] | null;
      capabilities: Record<string, boolean>;
    }
  >("features/auth/queries:resolveLegacyRoles"),
  getVariableRequest: fnRef<
    "query",
    { requestId: string },
    { vaultRef?: string; status: string; key: string } | null
  >("features/variables/requests/queries:getById"),
};

async function convexQuery<Ref extends FunctionReference<"query">>(
  ref: Ref,
  ...args: OptionalRestArgs<Ref>
): Promise<FunctionReturnType<Ref>> {
  const client = await getConvexClient();
  return client.query(ref, ...args);
}

async function convexMutation<Ref extends FunctionReference<"mutation">>(
  ref: Ref,
  ...args: OptionalRestArgs<Ref>
): Promise<FunctionReturnType<Ref>> {
  const client = await getConvexClient();
  return client.mutation(ref, ...args);
}

async function convexAction<Ref extends FunctionReference<"action">>(
  ref: Ref,
  ...args: OptionalRestArgs<Ref>
): Promise<FunctionReturnType<Ref>> {
  const client = await getConvexClient();
  return client.action(ref, ...args);
}

// ============================================================================
// Device-session record / revoke (display + remote sign-out only)
// ============================================================================

/**
 * Record this CLI device as an active session so it shows up in the web
 * active-sessions UI and can be remotely revoked. Best-effort: a failure here
 * must never block a successful login.
 */
export async function recordDeviceSession(
  deviceName: string,
  sessionId: string
): Promise<void> {
  try {
    await convexMutation(refs.deviceSessionRecord, {
      deviceName,
      clientType: "cli",
      sessionId,
    });
  } catch {
    // Non-fatal — the session record is a convenience, not load-bearing.
  }
}

/**
 * Best-effort remote revoke of a device session by its WorkOS session id.
 * Used on logout so the session disappears from the active-sessions UI and the
 * WorkOS session is invalidated server-side.
 */
export async function revokeDeviceSession(sessionId: string): Promise<void> {
  try {
    await convexMutation(refs.deviceSessionRevoke, { sessionId });
  } catch {
    // Non-fatal — local credentials are cleared regardless.
  }
}

export async function revokeDeviceSessionForAccount(
  account: Account,
  sessionId: string
): Promise<void> {
  try {
    const client = await getConvexClientForAccount(account);
    await client.mutation(refs.deviceSessionRevoke, { sessionId });
  } catch {
    // Non-fatal — local credentials are cleared regardless.
  }
}

// ============================================================================
// Feature helpers
// ============================================================================

function numericFeature(
  resolved: ResolvedFeatures,
  key: string,
  fallback: number | null = null
): number | null {
  const value = resolved?.features?.[key]?.value;
  return typeof value === "number" ? value : fallback;
}

function booleanFeature(
  resolved: ResolvedFeatures,
  key: string,
  fallback = false
): boolean {
  const value = resolved?.features?.[key]?.value;
  return typeof value === "boolean" ? value : fallback;
}

// ============================================================================
// API client
// ============================================================================

export class APIClient {
  // ============================================
  // High-level methods — DIRECT to Convex
  // ============================================

  /**
   * Current authenticated user. Verifies the session is live server-side (an
   * authed Convex query) and returns the identity captured at login.
   */
  async getCurrentUser(): Promise<User> {
    const account = getActiveAccount();
    if (!account) {
      throw new APIError(
        "You are not logged in. Run `envpilot login`.",
        401,
        "NOT_AUTHENTICATED"
      );
    }
    // Round-trips to Convex with a fresh JWT; throws if the session is dead.
    await convexQuery(refs.listOrganizations, {});
    return account.user;
  }

  /** List organizations the user belongs to (with tier + role). */
  async listOrganizations(): Promise<Organization[]> {
    const orgs = await convexQuery(refs.listOrganizations, {});
    const orgIds = orgs.map((o) => o._id);

    let tiers: ResolvedFeatures[] = [];
    if (orgIds.length > 0) {
      try {
        tiers = await convexQuery(refs.getResolvedFeaturesBatch, {
          organizationIds: orgIds,
        });
      } catch {
        tiers = [];
      }
    }

    return orgs.map((org, index) => ({
      _id: org._id,
      name: org.name,
      slug: org.slug,
      tier: (tiers[index]?.tierName ?? "free") as Organization["tier"],
      role: org.role,
      unifiedRole: normalizeOrgRole(org.role),
      description: org.description,
      logoUrl: org.logoUrl,
    }));
  }

  /** List projects in an organization, with unified-role + assignment info. */
  async listProjects(organizationId: string): Promise<Project[]> {
    const [projects, membership] = await Promise.all([
      convexQuery(refs.listProjectsWithStats, { organizationId }),
      convexQuery(refs.getMembership, { organizationId }),
    ]);

    const unifiedRole = normalizeOrgRole(membership?.role);
    const isOwner = unifiedRole === "owner";
    const isDeveloper = unifiedRole === "developer";
    const legacyProjectRole = isOwner
      ? null
      : isDeveloper
        ? "developer"
        : "manager";

    return Promise.all(
      projects.map(async (project) => {
        let assigned = isOwner;
        let environmentScope: string[] | null = null;
        if (!isOwner) {
          // resolveLegacyRoles resolves the role's environment DEFAULT and
          // narrows it by the member's own override (effectiveEnvironments),
          // rather than reading the raw per-member row — a role-slug check
          // like `isDeveloper` here would silently report `null` (unrestricted)
          // for a scoped custom role, e.g. an env-scoped "editor".
          const resolved = await convexQuery(refs.resolveProjectRoles, {
            projectId: project._id,
          });
          assigned = resolved.assigned;
          environmentScope = resolved.environmentScope;
        }
        return {
          _id: project._id,
          name: project.name,
          slug: project.slug,
          description: project.description,
          icon: project.icon,
          color: project.color,
          organizationId: project.organizationId,
          userRole: unifiedRole,
          projectRole: legacyProjectRole,
          unifiedRole,
          assigned,
          environmentScope,
        };
      })
    );
  }

  /** Create a project; the server makes the slug when none is given. */
  async createProject(input: {
    organizationId: string;
    name: string;
    slug?: string;
    description?: string;
  }): Promise<Project> {
    const projectId = await convexMutation(refs.createProject, input);
    // It exists now. Failing here would hide that, so fall back to what we know.
    return this.getProject(projectId).catch(() => ({
      _id: projectId,
      name: input.name.trim(),
      slug: input.slug ?? "",
      organizationId: input.organizationId,
    }));
  }

  /** Get a single project (metadata) by id. */
  async getProject(projectId: string): Promise<Project> {
    const project = await convexQuery(refs.getProject, { projectId });
    if (!project) {
      throw new APIError("Project not found", 404, "PROJECT_NOT_FOUND");
    }
    return {
      _id: project._id,
      name: project.name,
      slug: project.slug,
      organizationId: project.organizationId,
      description: project.description,
      icon: project.icon,
      color: project.color,
    };
  }

  /**
   * Compute the variable fingerprint from Convex METADATA (no vault decryption).
   * Byte-compatible with the fingerprint writeCache stores from a full fetch:
   * both hash `${_id}:${version}:${updatedAt}` over the accessible variables in
   * the requested environment.
   *
   * Also reports how the environment filter carved up the accessible set, so
   * `run` can say "injected 8 of 12 — 4 exist only in staging" instead of
   * silently dropping variables that live in other environments.
   */
  async checkFingerprint(
    projectId: string,
    environment?: string,
    _organizationId?: string
  ): Promise<FingerprintCheck> {
    const rows = await convexQuery(refs.listVariablesWithAccess, { projectId });
    const accessible = rows.filter((row) => row.hasAccess);
    const matching: typeof accessible = [];
    const otherEnvKeys: FingerprintCheck["otherEnvKeys"] = [];
    for (const row of accessible) {
      if (!environment || row.environments.includes(environment)) {
        matching.push(row);
      } else {
        otherEnvKeys.push({ key: row.key, environments: row.environments });
      }
    }

    const asVariables = matching.map(
      (row) =>
        ({
          _id: row._id,
          version: row.version,
          updatedAt: row.updatedAt,
        }) as Variable
    );
    return {
      fingerprint: computeFingerprint(asVariables),
      totalAccessible: accessible.length,
      matchingCount: matching.length,
      otherEnvKeys,
    };
  }

  /**
   * Keys hidden from the caller by environment scope (doctor-only). Keys
   * only, never values; empty when the caller is unrestricted.
   */
  async getHiddenByScope(projectId: string): Promise<HiddenByScopeRow> {
    return convexQuery(refs.hiddenByScope, { projectId });
  }

  /** List variable requests for a project (Convex). */
  async listVariableRequests(
    projectId: string,
    status?: VariableRequestStatus
  ): Promise<VariableRequest[]> {
    return convexQuery(refs.listVariableRequests, { projectId, status });
  }

  /** Tier + usage snapshot for an organization (Convex). */
  async getUsage(organizationId: string): Promise<UsageInfo> {
    const membership = await convexQuery(refs.getMembership, {
      organizationId,
    });
    if (!membership) {
      throw new APIError(
        "You are not a member of this organization",
        403,
        "FORBIDDEN"
      );
    }

    const [usageData, enforcementEnabled, resolved] = await Promise.all([
      convexQuery(refs.getOrganizationUsage, { organizationId }),
      convexQuery(refs.isEnforcementEnabled, {}),
      convexQuery(refs.getResolvedFeatures, { organizationId }),
    ]);

    if (!usageData) {
      throw new APIError(
        "Organization not found",
        404,
        "ORGANIZATION_NOT_FOUND"
      );
    }

    return {
      tier: (resolved?.tierName ?? usageData.tier) as UsageInfo["tier"],
      enforcementEnabled,
      limits: {
        projects: numericFeature(resolved, "max_projects"),
        variablesPerProject: numericFeature(
          resolved,
          "max_variables_per_project"
        ),
        teamMembers: numericFeature(resolved, "max_team_members"),
      },
      usage: usageData.usage,
      features: {
        versionHistory: booleanFeature(resolved, "variable_version_history"),
        bulkImport: booleanFeature(resolved, "bulk_import"),
        extensionAccess: booleanFeature(resolved, "extension_access", true),
        granularPermissions: booleanFeature(resolved, "granular_permissions"),
        auditLogRetentionDays:
          numericFeature(resolved, "audit_log_retention_days") ?? 7,
      },
    };
  }

  // ============================================
  // High-level methods — VAULT (over HTTP)
  // ============================================

  /**
   * List variables in a project WITH decrypted values (vault path).
   * Returns the variable list, the response meta (unified role / scope info),
   * and any keys that failed vault decryption (skipped server-side).
   */
  async listVariables(
    projectId: string,
    environment?: string,
    _organizationId?: string
  ): Promise<{
    variables: Variable[];
    meta: VariablesMeta | undefined;
    decryptionFailures: string[];
    truncatedAt: number | undefined;
  }> {
    // Direct Convex action (encrypts/decrypts server-side) — replaces the
    // deleted GET /api/cli/variables vault route.
    const result = await convexAction(refs.pullValues, {
      projectId,
      ...(environment ? { environment } : {}),
    });

    const variables: Variable[] = [];
    for (const row of result.variables) {
      // Variables whose value failed to decrypt are surfaced via
      // meta.decryptionFailures and NOT injected — matching the old
      // GET /api/cli/variables route, which omitted them from `data`
      // entirely (never wrote a "[DECRYPTION_FAILED]" placeholder to .env).
      if (row.value === "[DECRYPTION_FAILED]") continue;
      variables.push({
        _id: row._id,
        key: row.key,
        value: row.value,
        // The CLI Variable type expects a single environment string. Echo the
        // requested one, else the first the variable belongs to.
        environment: (environment ??
          row.environments[0] ??
          "development") as Variable["environment"],
        projectId: row.projectId,
        description: row.description,
        isSensitive: row.isSensitive,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        access: row.access,
      });
    }

    // Preserve the legacy meta block old CLI builds derive .env protection
    // from (role / projectRole are passthrough keys of CliVariablesMeta).
    const meta = {
      total: variables.length,
      environment: environment ?? "all",
      role: result.meta.role,
      projectRole: result.meta.projectRole,
      unifiedRole: result.meta.unifiedRole,
      assigned: result.meta.assigned,
      grantOnly: result.meta.grantOnly,
      environmentScope: result.meta.environmentScope,
      hasWriteAccess: result.meta.hasWriteAccess,
      scopeRestricted: result.meta.scopeRestricted,
      decryptionFailures: result.meta.decryptionFailures,
      truncatedAt: result.meta.truncatedAt,
      capabilities: result.meta.capabilities,
    } as unknown as VariablesMeta;

    return {
      variables,
      meta,
      decryptionFailures: result.meta.decryptionFailures ?? [],
      truncatedAt: result.meta.truncatedAt,
    };
  }

  /**
   * Bulk create/update variables (vault path — encrypts values server-side).
   *
   * Without `request`, a push touching a protected environment throws a
   * PROTECTED_ENVIRONMENT error before any vault write (see
   * isProtectedEnvironmentError in lib/errors.ts). With `request: true`,
   * every changed or new key is filed as a change request instead, and the
   * result carries `requested`.
   */
  async bulkUpsertVariables(data: {
    projectId: string;
    environment: string;
    variables: Array<{
      key: string;
      value: string;
      description?: string;
      isSensitive?: boolean;
    }>;
    mode: "merge" | "replace";
    organizationId?: string;
    request?: boolean;
  }): Promise<PushBulkResult> {
    // Direct Convex action (encrypts server-side, diffs against existing) —
    // replaces the deleted POST /api/cli/variables/bulk vault route.
    return convexAction(refs.pushBulk, {
      projectId: data.projectId,
      environment: data.environment,
      variables: data.variables,
      mode: data.mode,
      ...(data.request ? { request: true } : {}),
    });
  }

  /**
   * Create a single variable with its value. Auto-files a change request
   * (no explicit flag needed) when the target environment is protected —
   * the result carries `requested` instead of `_id` in that case.
   */
  async createVariableValue(
    projectId: string,
    environments: string[],
    key: string,
    value: string,
    opts?: { description?: string; isSensitive?: boolean }
  ): Promise<ValueWriteResult> {
    return convexAction(refs.createWithValue, {
      projectId,
      key,
      value,
      environments,
      isSensitive: opts?.isSensitive,
      description: opts?.description,
      source: "cli",
    });
  }

  /**
   * Update a single variable's value. Same auto-file-on-protected behavior
   * as {@link createVariableValue}.
   */
  async updateVariableValue(
    variableId: string,
    opts: { value?: string; description?: string; isSensitive?: boolean }
  ): Promise<ValueWriteResult> {
    return convexAction(refs.updateWithValue, {
      variableId,
      value: opts.value,
      description: opts.description,
      isSensitive: opts.isSensitive,
      source: "cli",
    });
  }

  /**
   * File a variable change request directly (delete/restore/rollback, or a
   * create/update the caller already knows is protected). Mints a vault
   * object itself when `value` is supplied.
   */
  async createVariableChange(input: {
    projectId: string;
    kind: ChangeRequestKind;
    variableId?: string;
    key?: string;
    value?: string;
    description?: string;
    environments?: string[];
    isSensitive?: boolean;
    targetVersion?: number;
    reason?: string;
  }): Promise<{ requestId: string }> {
    return convexAction(refs.createVariableChange, {
      ...input,
      source: "cli",
    });
  }

  /**
   * File a change request for a resource with no value of its own (account,
   * file). Variables should prefer {@link createVariableChange}, which also
   * stages a vault object when the proposal carries a value.
   */
  async createChangeRequest(input: {
    projectId: string;
    resourceType: "variable" | "account" | "file";
    kind: ChangeRequestKind;
    targetId?: string;
    environments: string[];
    payload: Record<string, unknown>;
    label: string;
    reason?: string;
  }): Promise<{ requestId: string }> {
    const requestId = await convexMutation(refs.createChangeRequest, {
      projectId: input.projectId,
      resourceType: input.resourceType,
      kind: input.kind,
      targetId: input.targetId,
      environments: input.environments,
      payload: JSON.stringify(input.payload),
      label: input.label,
      reason: input.reason,
      source: "cli",
    });
    return { requestId };
  }

  /** List change requests for a project (protected-environment proposals). */
  async listChangeRequests(
    projectId: string,
    status?: ChangeRequestStatus
  ): Promise<ChangeRequestRow[]> {
    return convexQuery(refs.listChangeRequests, { projectId, status });
  }

  /**
   * Fetch a single change request by id, regardless of which project it
   * belongs to. Throws "Change request not found" (see
   * isChangeRequestNotFoundError in lib/errors.ts) when the id doesn't exist
   * or is out of the caller's scope — including when it is actually an
   * ordinary variable request id.
   */
  async getChangeRequest(requestId: string): Promise<ChangeRequestRow> {
    return convexQuery(refs.getChangeRequest, { requestId });
  }

  /** Approve or reject a change request (protected-environment proposal). */
  async reviewChangeRequest(
    requestId: string,
    decision: "approve" | "reject",
    reason?: string
  ): Promise<"applied" | "rejected"> {
    return convexMutation(refs.reviewChangeRequest, {
      requestId,
      decision,
      reason,
    });
  }

  /** Cancel a pending change request (requester or a reviewer). */
  async cancelChangeRequest(requestId: string): Promise<void> {
    await convexMutation(refs.cancelChangeRequestRef, { requestId });
  }

  /**
   * Submit a variable request (developers only). Goes over the vault path
   * because the requested value is encrypted into WorkOS Vault server-side;
   * owners/PMs/team leads get a 403 here and create variables directly.
   */
  async createVariableRequest(
    data: CreateVariableRequestBody
  ): Promise<VariableRequest> {
    // Direct Convex action (encrypts the proposed value server-side) —
    // replaces the deleted POST /api/cli/variable-requests vault route.
    const created = await convexAction(refs.createVariableRequest, {
      projectId: data.projectId,
      key: data.key,
      value: data.value,
      environments: data.environments,
      isSensitive: data.isSensitive,
      description: data.description,
    });
    if (!created) {
      throw new APIError("No variable request returned by server", 500);
    }
    return created;
  }

  /** Approve or reject a request that already carries a value (developer flow). */
  async reviewRequest(
    requestId: string,
    action: "approve" | "reject",
    reviewReason?: string
  ): Promise<void> {
    await convexMutation(refs.reviewRequest, {
      requestId,
      action,
      reviewReason,
    });
  }

  /**
   * Approve a VALUELESS (machine) request by supplying the secret value —
   * the server encrypts it into the vault at approval time.
   */
  async approveRequestWithValue(
    requestId: string,
    value: string,
    reviewReason?: string
  ): Promise<void> {
    await convexAction(refs.approveRequestWithValue, {
      requestId,
      value,
      reviewReason,
    });
  }

  /** Cancel a pending request (requester or a reviewer). */
  async cancelRequest(requestId: string): Promise<void> {
    await convexMutation(refs.cancelRequest, { requestId });
  }

  /**
   * Role + capability snapshot for the caller in one project. Used by the
   * CLI ONLY to route flows (direct write vs request) and phrase denials —
   * the Convex mutations remain the enforcement boundary.
   */
  async resolveProjectRoles(projectId: string): Promise<{
    role: string;
    assigned: boolean;
    grantOnly: boolean;
    environmentScope: string[] | null;
    capabilities: Record<string, boolean>;
  }> {
    return convexQuery(refs.resolveProjectRoles, { projectId });
  }

  /**
   * One request by id — enough to know whether it is pending and whether it
   * carries a value (machine requests don't; approval must supply one).
   */
  async getVariableRequest(
    requestId: string
  ): Promise<{ vaultRef?: string; status: string; key: string } | null> {
    return convexQuery(refs.getVariableRequest, { requestId });
  }

  /** Soft-delete a single variable by id (moves it to trash). */
  async removeVariable(variableId: string): Promise<void> {
    await convexMutation(refs.removeVariable, { variableId });
  }

  /**
   * Set a single variable's value in one environment — upsert via the bulk
   * vault path with merge semantics (creates if absent, updates if present;
   * leaves every other variable untouched).
   *
   * Throws when the server accepted the call but wrote nothing (the single
   * entry was skipped/denied by variable-level authorization) — a silent
   * "success" here would lie to the user.
   */
  async setVariable(
    projectId: string,
    environment: string,
    key: string,
    value: string,
    opts?: { description?: string; isSensitive?: boolean }
  ): Promise<{ created: number; updated: number; unchanged: boolean }> {
    const result = await convexAction(refs.pushBulk, {
      projectId,
      environment,
      variables: [
        {
          key,
          value,
          description: opts?.description,
          isSensitive: opts?.isSensitive,
        },
      ],
      mode: "merge",
    });
    if (result.deniedKeys?.includes(key)) {
      throw new APIError(
        `You do not have write access to ${key}.`,
        403,
        "PERMISSION_DENIED"
      );
    }
    // created 0 + updated 0 without a denial means the requested state was
    // already satisfied (unchanged value) — idempotent success, not an error.
    return {
      created: result.created,
      updated: result.updated,
      unchanged: result.created === 0 && result.updated === 0,
    };
  }

  // ============================================
  // High-level methods — SECRET FILES
  // ============================================

  /**
   * List a project's secret files. METADATA ONLY — no decryption, no vault
   * reads, no download audit entries. `files status` runs entirely on this.
   */
  async listSecretFiles(
    projectId: string,
    environment?: string
  ): Promise<SecretFileRow[]> {
    return convexQuery(refs.listFiles, {
      projectId,
      ...(environment ? { environment } : {}),
    });
  }

  /** Decrypt ONE file. Audited server-side on every call. */
  async getSecretFileContent(fileId: string): Promise<SecretFileContent> {
    return convexAction(refs.getFileContent, { fileId, source: "cli" });
  }

  /**
   * Upload a new secret file, or replace an existing one's contents.
   * Without `request`, a protected environment throws PROTECTED_ENVIRONMENT
   * before any upload. With `request: true`, the result carries `requested`
   * instead of the file's id.
   */
  async uploadSecretFile(input: {
    projectId: string;
    name: string;
    path: string;
    content: string;
    mode?: string;
    contentType?: string;
    description?: string;
    environments: string[];
    replaceFileId?: string;
    request?: boolean;
  }): Promise<
    | { fileId: string; size: number; sha256: string }
    | { requested: true; requestId: string }
  > {
    return convexAction(refs.uploadFile, input);
  }

  /** Move a secret file to the trash. */
  async removeSecretFile(fileId: string): Promise<string> {
    return convexMutation(refs.removeFile, { fileId });
  }

  /**
   * Remove ONE environment from a secret file, atomically. Used by
   * `files rm --env` to detach an environment instead of trashing the file
   * for all of them. The server derives the surviving set from the row, so a
   * concurrent edit by someone else cannot be clobbered by a stale array.
   */
  async detachSecretFileEnvironment(
    fileId: string,
    environment: string
  ): Promise<{ remaining: string[] }> {
    return convexMutation(refs.detachFileEnvironment, { fileId, environment });
  }

  /**
   * Metadata for the active variable holding `key` in `environment` (id +
   * the FULL environments list, so single-env commands can detect that the
   * variable is shared across environments). Returns null if absent.
   */
  async findVariable(
    projectId: string,
    environment: string,
    key: string
  ): Promise<{ _id: string; environments: string[] } | null> {
    // High limit: the default 500-row window would silently miss keys in
    // large projects and report them as "not found".
    const rows = await convexQuery(refs.listVariablesWithAccess, {
      projectId,
      limit: 5000,
    });
    const match = rows.find(
      (row) =>
        row.key === key &&
        row.hasAccess &&
        row.environments.includes(environment)
    );
    return match ? { _id: match._id, environments: match.environments } : null;
  }

  /**
   * Re-scope a shared variable: atomically detach `environment` from it
   * server-side (the mutation re-reads the row, so a concurrent edit can't
   * be clobbered by a stale client-side array).
   */
  async removeVariableFromEnvironment(
    variableId: string,
    environment: string
  ): Promise<void> {
    await convexMutation(refs.removeVariableFromEnvironment, {
      variableId,
      environment,
    });
  }
}

/**
 * Create a new API client with default config.
 */
export function createAPIClient(): APIClient {
  return new APIClient();
}
