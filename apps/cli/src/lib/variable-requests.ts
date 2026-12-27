import { z } from "zod";
import type { VariableRequest, VariableRequestStatus } from "../types/index.js";
import { normalizeOrgRole } from "./roles.js";

export const ALL_REQUEST_ENVIRONMENTS = [
  "development",
  "staging",
  "production",
] as const;
export type RequestEnvironment = (typeof ALL_REQUEST_ENVIRONMENTS)[number];

export const requestKeySchema = z
  .string()
  .min(1, "Key is required")
  .max(100, "Key must be 100 characters or less")
  .regex(
    /^[A-Z][A-Z0-9_]*$/,
    "Key must be uppercase, start with a letter, and contain only letters, numbers, and underscores"
  );

export const requestValueSchema = z.string().min(1, "Value is required");

export const requestDescriptionSchema = z
  .string()
  .max(500, "Description must be 500 characters or less");

export interface CreateVariableRequestBody {
  projectId: string;
  key: string;
  value: string;
  description?: string;
  environments: RequestEnvironment[];
  isSensitive?: boolean;
}

export function validateRequestKey(
  key: string
): { valid: true } | { valid: false; error: string } {
  const result = requestKeySchema.safeParse(key);
  if (result.success) return { valid: true };
  return {
    valid: false,
    error: result.error.issues[0]?.message ?? "Invalid key",
  };
}

export function validateRequestValue(
  value: string
): { valid: true } | { valid: false; error: string } {
  const result = requestValueSchema.safeParse(value);
  if (result.success) return { valid: true };
  return {
    valid: false,
    error: result.error.issues[0]?.message ?? "Invalid value",
  };
}

export function validateRequestDescription(
  description: string
): { valid: true } | { valid: false; error: string } {
  if (description.length === 0) return { valid: true };
  const result = requestDescriptionSchema.safeParse(description);
  if (result.success) return { valid: true };
  return {
    valid: false,
    error: result.error.issues[0]?.message ?? "Invalid description",
  };
}

export function allowedRequestEnvironments(
  environmentScope: string[] | null | undefined
): RequestEnvironment[] {
  if (environmentScope == null) {
    return [...ALL_REQUEST_ENVIRONMENTS];
  }
  return ALL_REQUEST_ENVIRONMENTS.filter((env) =>
    environmentScope.includes(env)
  );
}

export function buildCreateVariableRequestBody(input: {
  projectId: string;
  key: string;
  value: string;
  description?: string;
  environments: string[];
  isSensitive?: boolean;
}): CreateVariableRequestBody {
  const description = input.description?.trim();
  return {
    projectId: input.projectId,
    key: input.key.trim(),
    value: input.value,
    ...(description ? { description } : {}),
    environments: input.environments as RequestEnvironment[],
    isSensitive: input.isSensitive ?? false,
  };
}

export interface RequestProjectCandidate {
  _id: string;
  name: string;
  organizationId: string;
  unifiedRole?: string | null;
  role?: string | null;
  assigned?: boolean;
  environmentScope?: string[] | null;
  capabilities?: Record<string, boolean> | null;
}

export interface RequestTarget {
  projectId: string;
  projectName: string;
  organizationId: string;
  organizationName: string;
  environmentScope?: string[] | null;
}

export function canSubmitRequests(input: {
  capabilities?: Record<string, boolean> | null;
  role?: string | null;
}): boolean {
  if (input.capabilities) {
    return input.capabilities["project.requests.submit"] === true;
  }
  return normalizeOrgRole(input.role) === "developer";
}

export function isRequestEligibleProject(
  project: Pick<
    RequestProjectCandidate,
    "unifiedRole" | "role" | "assigned" | "capabilities"
  >
): boolean {
  return (
    canSubmitRequests({
      capabilities: project.capabilities,
      role: project.unifiedRole ?? project.role,
    }) && project.assigned === true
  );
}

export function buildEligibleRequestTargets(
  projects: RequestProjectCandidate[],
  orgNameById: Record<string, string>
): RequestTarget[] {
  const targets: RequestTarget[] = [];
  for (const project of projects) {
    if (!isRequestEligibleProject(project)) continue;
    targets.push({
      projectId: project._id,
      projectName: project.name,
      organizationId: project.organizationId,
      organizationName:
        orgNameById[project.organizationId] ?? project.organizationId,
      environmentScope: project.environmentScope ?? null,
    });
  }
  return targets;
}

export function formatProjectChoiceLabel(
  target: Pick<RequestTarget, "projectName" | "organizationName">
): string {
  return `${target.projectName} — ${target.organizationName}`;
}

export function buildProjectChoices(
  targets: RequestTarget[]
): Array<{ name: string; value: string }> {
  return targets.map((t) => ({
    name: formatProjectChoiceLabel(t),
    value: t.projectId,
  }));
}

export function formatRequestContextBanner(input: {
  email: string;
  projectName: string;
  organizationName: string;
}): string {
  return (
    `Requesting as ${input.email}\n` +
    `Project: ${input.projectName}  ·  Organization: ${input.organizationName}`
  );
}

const SUMMARY_LABEL_WIDTH = 15;

export function formatRequestSummary(input: {
  key: string;
  projectName: string;
  organizationName: string;
  environments: string[];
  isSensitive: boolean;
}): string {
  const rows: Array<[string, string]> = [
    ["Key:", input.key],
    [
      "Project:",
      formatProjectChoiceLabel({
        projectName: input.projectName,
        organizationName: input.organizationName,
      }),
    ],
    ["Environments:", input.environments.join(", ")],
    ["Sensitive:", input.isSensitive ? "yes" : "no"],
  ];
  return rows
    .map(([label, value]) => `${label.padEnd(SUMMARY_LABEL_WIDTH)}${value}`)
    .join("\n");
}

export function formatRequestSuccessMessage(input: {
  key: string;
  projectName: string;
  organizationName: string;
}): string {
  return `Request "${input.key}" submitted for ${input.projectName} (${input.organizationName}) — pending review.`;
}

export function formatRequestsListHeader(input: {
  projectName: string;
  organizationName: string;
}): string {
  return `Requests for ${formatProjectChoiceLabel(input)}`;
}

export interface VariableRequestRow {
  id: string;
  key: string;
  environments: string;
  status: VariableRequestStatus;
  requested: string;
  reason: string;
  [key: string]: string | number | boolean | undefined;
}

export function formatRequestRow(
  request: Pick<
    VariableRequest,
    "_id" | "key" | "environments" | "status" | "createdAt" | "reviewReason"
  >
): VariableRequestRow {
  return {
    id: request._id,
    key: request.key,
    environments: request.environments.join(", "),
    status: request.status,
    requested: new Date(request.createdAt).toLocaleDateString(),
    reason: request.reviewReason ?? "",
  };
}

export function formatRequestRows(
  requests: Array<
    Pick<
      VariableRequest,
      "_id" | "key" | "environments" | "status" | "createdAt" | "reviewReason"
    >
  >
): VariableRequestRow[] {
  return requests.map(formatRequestRow);
}
