import { z } from "zod";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { sanitizeConvexError } from "@/lib/error-messages";
import { createLogger } from "@/lib/logger";
import { mcpBackend, type McpBackend } from "./backend";

/** What every MCP tool file shares: inputs, result shapes and the runner. */

type ToolResult = {
  content: [{ type: "text"; text: string }];
  structuredContent?: Record<string, unknown>;
  isError?: true;
};

const log = createLogger("mcp");

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://www.envpilot.dev";

export const environmentEnum = z
  .enum(["development", "staging", "production"])
  .describe("Exact environment name: development | staging | production");

export const organizationInput = z
  .string()
  .optional()
  .describe(
    "Organization slug, for accounts that belong to more than one organization."
  );

export function structured<T extends Record<string, unknown>>(
  data: T
): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function textOnly(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function toolError(err: unknown): ToolResult {
  const message =
    err instanceof Error ? sanitizeConvexError(err) : "Request failed";
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function docReviewUrl(projectSlug: string, docSlug: string): string {
  return `${APP_URL}/dashboard/projects/${encodeURIComponent(projectSlug)}/docs/${encodeURIComponent(docSlug)}`;
}

export function requestsUrl(projectSlug: string): string {
  return `${APP_URL}/dashboard/projects/${encodeURIComponent(projectSlug)}/requests`;
}

export const environmentsInput = z
  .array(environmentEnum)
  .min(1)
  .describe("Environments this applies to, e.g. ['development']");

// Writes into a protected environment are never applied directly over MCP:
// they become a change request a second person approves.
export const writeResultShape = {
  status: z.enum(["created", "updated", "proposed"]),
  requestId: z.string().optional(),
  protectedEnvironments: z.array(z.string()).optional(),
  reviewUrl: z
    .string()
    .optional()
    .describe("Where a person approves a proposed change"),
};

export type ConvexWriteResult =
  | { status: "created" | "updated" }
  | {
      status: "proposed";
      requestId: string;
      protectedEnvironments: string[];
    };

export function writeResult(projectSlug: string, result: ConvexWriteResult) {
  return result.status === "proposed"
    ? { ...result, reviewUrl: requestsUrl(projectSlug) }
    : { status: result.status };
}

// Connector review rules: anything not read-only is marked destructive.
export const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
} as const;

export const projectInput = z.string().describe("Project slug");

/** Runs one tool call: signs in the backend, turns errors into text, logs. */
export const run = async (
  tool: string,
  authInfo: AuthInfo | undefined,
  fn: (backend: McpBackend) => Promise<ToolResult>
): Promise<ToolResult> => {
  const started = performance.now();
  let result: ToolResult;
  try {
    if (!authInfo) throw new Error("Missing or invalid credentials.");
    result = await fn(mcpBackend(authInfo.token));
  } catch (err) {
    result = toolError(err);
  }
  log.info("tool_call", {
    tool,
    duration_ms: Math.round(performance.now() - started),
    result_chars: result.content[0].text.length,
    is_error: result.isError === true,
  });
  return result;
};
