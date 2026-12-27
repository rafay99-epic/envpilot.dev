import chalk from "chalk";
import { linkProblem } from "./project-config.js";
import { isJsonOutput, printJson } from "./json-output.js";
import { captureError, flushSentry } from "./sentry.js";
import type { ProjectConfigV2 } from "../types/index.js";

/**
 * Custom error class for CLI errors
 */
export class CLIError extends Error {
  constructor(
    message: string,
    public code: string,
    public suggestion?: string
  ) {
    super(message);
    this.name = "CLIError";
  }
}

/**
 * Error codes and their corresponding messages
 */
export const ErrorCodes = {
  NOT_AUTHENTICATED: "NOT_AUTHENTICATED",
  NOT_INITIALIZED: "NOT_INITIALIZED",
  PROJECT_NOT_FOUND: "PROJECT_NOT_FOUND",
  ORGANIZATION_NOT_FOUND: "ORGANIZATION_NOT_FOUND",
  VARIABLE_NOT_FOUND: "VARIABLE_NOT_FOUND",
  INVALID_CONFIG: "INVALID_CONFIG",
  NETWORK_ERROR: "NETWORK_ERROR",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  TIER_LIMIT_EXCEEDED: "TIER_LIMIT_EXCEEDED",
  FILE_NOT_FOUND: "FILE_NOT_FOUND",
  INVALID_INPUT: "INVALID_INPUT",
  INCOMPLETE_SECRETS: "INCOMPLETE_SECRETS",
  NEEDS_INPUT: "NEEDS_INPUT",
  UPGRADE_REQUIRED: "UPGRADE_REQUIRED",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
} as const;

/**
 * Server token marking an org-wide access revocation (security hold /
 * membership removed). The backend throws it from the authz choke point; we
 * translate it to a plain "contact your organization" message rather than
 * leaking the raw guard string. See convex/lib/authz.ts.
 */
const ACCESS_SUSPENDED_TOKEN = "ACCESS_SUSPENDED";
const ACCESS_REVOKED_MESSAGE =
  "Your access to this organization has been revoked. Please contact your organization administrator.";
const EXPECTED_ERROR_CODES = new Set([
  ErrorCodes.NOT_AUTHENTICATED,
  ErrorCodes.INVALID_INPUT,
  ErrorCodes.NOT_INITIALIZED,
  ErrorCodes.INVALID_CONFIG,
  ErrorCodes.PROJECT_NOT_FOUND,
  ErrorCodes.ORGANIZATION_NOT_FOUND,
  ErrorCodes.NEEDS_INPUT,
  ErrorCodes.UPGRADE_REQUIRED,
  "SESSION_EXPIRED",
  "SESSION_REFRESH_OFFLINE",
]);
const SAFE_TELEMETRY_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  return typeof error.code === "string" && SAFE_TELEMETRY_CODE.test(error.code)
    ? error.code
    : undefined;
}

function telemetryTags(error: unknown): Record<string, string> {
  const tags: Record<string, string> = {};
  if (error instanceof Error) tags.errorType = error.name;

  const code = errorCode(error);
  if (code) tags.errorCode = code;

  if (error instanceof Error && "statusCode" in error) {
    const statusCode = error.statusCode;
    if (typeof statusCode === "number" && Number.isFinite(statusCode)) {
      tags.statusCode = String(statusCode);
    }
  }
  return tags;
}

function exitCode(error: unknown): number {
  switch (errorCode(error)) {
    case ErrorCodes.NOT_AUTHENTICATED:
    case "SESSION_EXPIRED":
      return 2;
    case ErrorCodes.PERMISSION_DENIED:
      return 3;
    case ErrorCodes.TIER_LIMIT_EXCEEDED:
      return 4;
    case ErrorCodes.INCOMPLETE_SECRETS:
      return 5;
    case ErrorCodes.NEEDS_INPUT:
      return 6;
    default:
      return 1;
  }
}

/**
 * Reduce a Convex error to the single user-facing sentence it carries.
 *
 * A ConvexError thrown inside an action arrives at the CLI wrapped in the
 * deployment's diagnostics: a request id, one or more "Uncaught ConvexError:"
 * layers (an action re-throwing a mutation's error double-wraps it), and a
 * source stack. Printing `error.message` raw dumped all of that at the user.
 *
 * Mirrors sanitizeConvexError in apps/web/src/lib/error-messages.ts — the two
 * surfaces must show the same sentence for the same failure.
 */
export function sanitizeConvexError(error: unknown): string {
  // In production the plain message is redacted to "Server Error" and only the
  // ConvexError payload survives, so prefer it when present.
  const data = (error as { data?: unknown })?.data;
  if (typeof data === "string" && data.trim().length > 0) {
    return data.trim();
  }

  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "An unexpected error occurred";

  const clean =
    raw
      .replace(/\[CONVEX [MAQ]\([^)]*\)\]\s*/g, "")
      .replace(/\[Request ID: [^\]]+\]\s*/g, "")
      .replace(/\s*at\s+\S+\s+\([^)]*\)/g, "")
      .replace(/^(Server Error\s*)?(Uncaught (Convex)?Error:\s*)+/i, "")
      .replace(/\/[\w./-]+\.(ts|js|tsx|jsx)(:\d+:\d+)?/g, "")
      .replace(/\.\.\//g, "")
      .replace(/\s*at handler\s*/g, "")
      .replace(/\s{2,}/g, " ")
      .trim() || "An unexpected error occurred";
  if (clean !== "Server Error") return clean;

  const request = /\[Request ID: ([^\]]+)\]/.exec(raw)?.[1];
  return `Something went wrong on the server${request ? ` (request ${request})` : ""}. Try again, and contact support if it keeps happening.`;
}

/** What happened, in words a person can read. */
function errorMessage(error: unknown): string {
  // ConvexError carries its payload on `.data` (the message body is redacted
  // in prod deployments) — check both.
  const data = (error as { data?: unknown })?.data;
  const raw = [
    error instanceof Error ? error.message : error ? String(error) : "",
    typeof data === "string" ? data : "",
  ].join(" ");
  if (raw.includes(ACCESS_SUSPENDED_TOKEN)) {
    return ACCESS_REVOKED_MESSAGE;
  }

  if (error instanceof CLIError) return error.message;
  return error instanceof Error ? sanitizeConvexError(error) : String(error);
}

/**
 * Format an error for display
 */
export function formatError(error: unknown): string {
  const message = chalk.red(`Error: ${errorMessage(error)}`);
  return error instanceof CLIError && error.suggestion
    ? `${message}\n${chalk.yellow("Suggestion:")} ${error.suggestion}`
    : message;
}

/**
 * Handle errors, report to Sentry, and exit with appropriate code.
 * Skips Sentry reporting for user-caused errors (auth, input, init).
 */
export async function handleError(error: unknown): Promise<never> {
  if (error instanceof Error && error.name === "ExitPromptError") {
    console.error("Cancelled.");
    process.exit(130);
  }

  // Set before the flush: a closed stdin can end the process while it waits.
  const exitWith = exitCode(error);
  process.exitCode = exitWith;
  if (isJsonOutput()) {
    printJson({
      error: {
        code: errorCode(error) ?? ErrorCodes.UNKNOWN_ERROR,
        message: errorMessage(error),
        suggestion: error instanceof CLIError ? error.suggestion : undefined,
      },
    });
  } else {
    console.error(formatError(error));
  }

  // Offline, DNS and connect timeouts are the user's network, not a bug.
  const code = errorCode(error);
  const expected =
    (code !== undefined && EXPECTED_ERROR_CODES.has(code)) ||
    isConnectivityError(error);
  if (!expected) captureError(error, telemetryTags(error));

  await flushSentry();
  process.exit(exitWith);
}

/**
 * Create common errors
 */
export function notAuthenticated(): CLIError {
  return new CLIError(
    "You are not authenticated.",
    ErrorCodes.NOT_AUTHENTICATED,
    "Run `envpilot login` to authenticate."
  );
}

/** No usable link here: either there is none, or it is damaged. */
export function notInitialized(): CLIError {
  const problem = linkProblem();
  if (problem) {
    return new CLIError(
      problem,
      ErrorCodes.INVALID_CONFIG,
      "Correct the file, or run `envpilot init --force` to link again."
    );
  }
  return new CLIError(
    "This directory is not initialized with Envpilot.",
    ErrorCodes.NOT_INITIALIZED,
    "Run `envpilot init` to initialize."
  );
}

/** `requested` is not linked in this directory. */
export function unknownProject(
  config: ProjectConfigV2,
  requested: string
): CLIError {
  const linked = config.projects.map((p) => p.projectName || p.projectId);
  return new CLIError(
    `Project not found in this directory: ${requested}`,
    ErrorCodes.PROJECT_NOT_FOUND,
    `Linked here: ${linked.join(", ")}.`
  );
}

export function notInOrganization(): CLIError {
  return invalidInput("You are not in an organization yet.");
}

export function organizationNotFound(
  organizations: readonly { slug: string }[],
  requested: string
): CLIError {
  return new CLIError(
    `Organization not found: ${requested}`,
    ErrorCodes.ORGANIZATION_NOT_FOUND,
    `Yours: ${organizations.map((org) => org.slug).join(", ")}.`
  );
}

/** `requested` is not a project the caller can open in the organization. */
export function projectNotFound(
  projects: readonly { slug: string }[],
  requested: string
): CLIError {
  return new CLIError(
    `Project not found: ${requested}`,
    ErrorCodes.PROJECT_NOT_FOUND,
    projects.length > 0
      ? `Available: ${projects.map((project) => project.slug).join(", ")}.`
      : undefined
  );
}

export function fileNotFound(path: string): CLIError {
  return new CLIError(`File not found: ${path}`, ErrorCodes.FILE_NOT_FOUND);
}

export function invalidInput(message: string): CLIError {
  return new CLIError(message, ErrorCodes.INVALID_INPUT);
}

/**
 * Payload Convex throws when a write touches a protected environment (see
 * convex/lib/protection.ts::ProtectedEnvironmentError). Mirrored here rather
 * than imported so the CLI never pulls in Convex server code.
 */
export type ProtectedEnvironmentErrorData = {
  code: "PROTECTED_ENVIRONMENT";
  message: string;
  environments: string[];
};

export function isProtectedEnvironmentError(
  err: unknown
): err is { data: ProtectedEnvironmentErrorData } {
  const data = (err as { data?: unknown })?.data;
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { code?: unknown }).code === "PROTECTED_ENVIRONMENT"
  );
}

/** "production is protected" / "staging, production are protected". */
export function formatProtectedEnvironments(environments: string[]): string {
  return `${environments.join(", ")} ${environments.length === 1 ? "is" : "are"} protected`;
}

/**
 * True when a change-request lookup failed because the id isn't a change
 * request at all (an ordinary variable request, or unknown). Thrown verbatim
 * by getForReview/review/cancel in convex/features/changeRequests — see
 * queries.ts and mutations.ts. Distinguishes "not a change request" (fall
 * back to the variable-request flow) from every other denial, which must
 * propagate instead of being silently swallowed.
 */
export function isChangeRequestNotFoundError(err: unknown): boolean {
  return sanitizeConvexError(err) === "Change request not found";
}

/**
 * True when an error is a CONNECTIVITY failure (offline, DNS, timeout) as
 * opposed to a server-side response (denial, 4xx/5xx). Used to decide
 * fail-open vs fail-closed: offline caches may be served on connectivity
 * failures, but NEVER when the server answered with a denial (access
 * suspended/revoked, membership gone).
 */
export function isConnectivityError(error: unknown): boolean {
  const code = (error as { code?: string })?.code ?? "";
  if (
    [
      // A session refresh that could not reach WorkOS (api.ts). Without this,
      // an offline run purged its cache instead of serving it.
      "SESSION_REFRESH_OFFLINE",
      "TIMEOUT",
      "ECONNREFUSED",
      "ECONNRESET",
      "ENOTFOUND",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "ENETUNREACH",
      "EHOSTUNREACH",
      "UND_ERR_CONNECT_TIMEOUT",
    ].includes(code)
  ) {
    return true;
  }
  // An error that carries an HTTP status is a server RESPONSE, not a
  // connectivity failure. APIError calls it statusCode and uses 0 for "no
  // response", which is still connectivity.
  const { status, statusCode } = (error ?? {}) as {
    status?: number;
    statusCode?: number;
  };
  if (status !== undefined || (statusCode !== undefined && statusCode !== 0)) {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
  // Anything Convex sent back is a server answer, even when it is about the
  // network (the vault action throws "Vault read failed (code=network_error)").
  if (
    (error as { data?: unknown })?.data !== undefined ||
    /\[CONVEX |\[Request ID:/.test(message)
  ) {
    return false;
  }
  return /fetch failed|network (error|request failed|timeout)|socket hang up|getaddrinfo|connect timeout/i.test(
    message
  );
}

/**
 * The resolved secret set cannot be trusted to boot an app: keys failed to
 * decrypt, the server capped its read, or a declared requirement is missing.
 *
 * `run` throws this INSTEAD of spawning. Continuing with a short set is what
 * turned a clear failure into an obscure one somewhere downstream, which is
 * the whole reason this error exists.
 */
export function incompleteSecrets(reasons: readonly string[]): CLIError {
  return new CLIError(
    `Refusing to run with an incomplete environment:\n  ${reasons.join("\n  ")}`,
    ErrorCodes.INCOMPLETE_SECRETS,
    "Fix the variables above, or pass --allow-partial to run anyway."
  );
}
