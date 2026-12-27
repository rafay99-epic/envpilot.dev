import chalk from "chalk";
import { linkProblem } from "./project-config.js";
import { isJsonOutput, printJson } from "./json-output.js";
import { captureError, flushSentry } from "./sentry.js";
import type { ProjectConfigV2 } from "../types/index.js";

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

export function sanitizeConvexError(error: unknown): string {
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

export function errorMessage(error: unknown): string {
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

export function formatError(error: unknown): string {
  const message = chalk.red(`Error: ${errorMessage(error)}`);
  return error instanceof CLIError && error.suggestion
    ? `${message}\n${chalk.yellow("Suggestion:")} ${error.suggestion}`
    : message;
}

export async function handleError(error: unknown): Promise<never> {
  if (error instanceof Error && error.name === "ExitPromptError") {
    console.error("Cancelled.");
    process.exit(130);
  }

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

  const code = errorCode(error);
  const expected =
    (code !== undefined && EXPECTED_ERROR_CODES.has(code)) ||
    isConnectivityError(error);
  if (!expected) captureError(error, telemetryTags(error));

  await flushSentry();
  process.exit(exitWith);
}

export function notAuthenticated(): CLIError {
  return new CLIError(
    "You are not authenticated.",
    ErrorCodes.NOT_AUTHENTICATED,
    "Run `envpilot login` to authenticate."
  );
}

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

export function formatProtectedEnvironments(environments: string[]): string {
  return `${environments.join(", ")} ${environments.length === 1 ? "is" : "are"} protected`;
}

export function isChangeRequestNotFoundError(err: unknown): boolean {
  return sanitizeConvexError(err) === "Change request not found";
}

export function isConnectivityError(error: unknown): boolean {
  const code = (error as { code?: string })?.code ?? "";
  if (
    [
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
  const { status, statusCode } = (error ?? {}) as {
    status?: number;
    statusCode?: number;
  };
  if (status !== undefined || (statusCode !== undefined && statusCode !== 0)) {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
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

export function incompleteSecrets(reasons: readonly string[]): CLIError {
  return new CLIError(
    `Refusing to run with an incomplete environment:\n  ${reasons.join("\n  ")}`,
    ErrorCodes.INCOMPLETE_SECRETS,
    "Fix the variables above, or pass --allow-partial to run anyway."
  );
}
