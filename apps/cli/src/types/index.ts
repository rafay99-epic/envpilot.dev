import { z } from "zod";

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  meta?: {
    total: number;
    page: number;
    limit: number;
  };
}

export const userSchema = z.object({
  id: z.string(),
  email: z.email(),
  name: z.string().optional(),
});

export type User = z.infer<typeof userSchema>;

export const accountSchema = z.object({
  id: z.string(),
  user: userSchema,
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  sessionId: z.string().optional(),
  deviceName: z.string().optional(),
  signedInAt: z.number().optional(),
  renewedAt: z.number().optional(),
  role: z.string().optional(),
  activeOrganizationId: z.string().optional(),
  activeProjectId: z.string().optional(),
});

export type Account = z.infer<typeof accountSchema>;

/** What is kept of an account whose session ended: never a token. */
const endedSessionSchema = accountSchema.omit({
  accessToken: true,
  refreshToken: true,
  sessionId: true,
});

export type EndedSession = z.infer<typeof endedSessionSchema>;

const organizationSchema = z.object({
  _id: z.string(),
  name: z.string(),
  slug: z.string(),
  tier: z.enum(["free", "pro"]),
  role: z.string().optional(),
  unifiedRole: z.string().nullable().optional(),
});

export type Organization = z.infer<typeof organizationSchema>;

export type ProjectRole = "viewer" | "developer" | "manager";

const projectSchema = z.object({
  _id: z.string(),
  name: z.string(),
  slug: z.string(),
  organizationId: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  userRole: z.string().nullable().optional(),
  projectRole: z.string().nullable().optional(),
  unifiedRole: z.string().nullable().optional(),
  assigned: z.boolean().optional(),
  environmentScope: z.array(z.string()).nullable().optional(),
  capabilities: z.record(z.string(), z.boolean()).nullable().optional(),
});

export type Project = z.infer<typeof projectSchema>;

export const variableTagSchema = z.object({
  _id: z.string(),
  name: z.string(),
  color: z.string(),
});

export type VariableTag = z.infer<typeof variableTagSchema>;

const variableSchema = z.object({
  _id: z.string(),
  key: z.string(),
  value: z.string(),
  environment: z.enum(["development", "staging", "production"]),
  projectId: z.string(),
  description: z.string().optional(),
  isSensitive: z.boolean().optional(),
  version: z.number().optional(),
  updatedAt: z.number().optional(),
  createdAt: z.number().optional(),
  tags: z.array(variableTagSchema).optional(),
  access: z.enum(["read", "write"]).optional(),
});

export type Variable = z.infer<typeof variableSchema>;

export const variablesMetaSchema = z.looseObject({
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  decryptionFailures: z.array(z.string()).optional(),
  unifiedRole: z.string().nullable().optional(),
  assigned: z.boolean().optional(),
  grantOnly: z.boolean().optional(),
  environmentScope: z.array(z.string()).nullable().optional(),
  hasWriteAccess: z.boolean().optional(),
  scopeRestricted: z.boolean().optional(),
  truncatedAt: z.number().optional(),
  capabilities: z.record(z.string(), z.boolean()).optional(),
});

export type VariablesMeta = z.infer<typeof variablesMetaSchema>;

export const environmentSchema = z.enum([
  "development",
  "staging",
  "production",
]);
export type Environment = z.infer<typeof environmentSchema>;

const cliConfigSchema = z.object({
  apiUrl: z.url(),
  accounts: z.record(z.string(), accountSchema).optional(),
  activeAccountId: z.string().optional(),
  endedSession: endedSessionSchema.optional(),
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
  activeProjectId: z.string().optional(),
  activeOrganizationId: z.string().optional(),
  user: userSchema.optional(),
  role: z.string().optional(),
});

export type CLIConfig = z.infer<typeof cliConfigSchema>;

export const projectConfigSchema = z.object({
  projectId: z.string(),
  organizationId: z.string(),
  environment: environmentSchema.default("development"),
});

export type ProjectConfig = z.infer<typeof projectConfigSchema>;

export const projectEntrySchema = z.object({
  projectId: z.string(),
  organizationId: z.string(),
  projectName: z.string().default(""),
  organizationName: z.string().default(""),
  environment: environmentSchema.default("development"),
  fileProtection: z.enum(["auto", "always", "never"]).optional(),
});
export type ProjectEntry = z.infer<typeof projectEntrySchema>;

export const projectConfigV2Schema = z.object({
  version: z.literal(1),
  activeProjectId: z.string(),
  projects: z.array(projectEntrySchema).min(1),
});
export type ProjectConfigV2 = z.infer<typeof projectConfigV2Schema>;

export const variableRequestStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "canceled",
]);
export type VariableRequestStatus = z.infer<typeof variableRequestStatusSchema>;

const variableRequestUserSchema = z
  .object({
    _id: z.string(),
    email: z.string().optional(),
    name: z.string().optional(),
  })
  .nullable()
  .optional();

const variableRequestSchema = z.object({
  _id: z.string(),
  key: z.string(),
  description: z.string().optional(),
  environments: z.array(z.string()),
  projectId: z.string(),
  organizationId: z.string().optional(),
  isSensitive: z.boolean().optional(),
  status: variableRequestStatusSchema,
  reviewReason: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number().optional(),
  requester: variableRequestUserSchema,
  reviewer: variableRequestUserSchema,
});
export type VariableRequest = z.infer<typeof variableRequestSchema>;

export interface AuthSession {
  code: string;
  status: "pending" | "authenticated" | "expired";
  accessToken?: string;
  expiresAt: number;
}

export interface CLIToken {
  token: string;
  expiresAt: number;
  projectId: string;
  organizationId: string;
}

export interface TierInfo {
  tier: "free" | "pro";
  apiAccessEnabled: boolean;
  limits: {
    projects: number;
    variablesPerProject: number;
    teamMembers: number;
  };
}

export interface UsageInfo {
  tier: "free" | "pro";
  enforcementEnabled: boolean;
  limits: {
    projects: number | null;
    variablesPerProject: number | null;
    teamMembers: number | null;
  };
  usage: {
    projects: number;
    teamMembers: number;
    pendingInvitations: number;
    totalVariables: number;
    maxVariablesInProject: number;
    maxVariablesProjectName: string;
    variablesPerProject: Array<{
      projectId: string;
      projectName: string;
      count: number;
    }>;
  };
  features: {
    versionHistory: boolean;
    bulkImport: boolean;
    extensionAccess: boolean;
    granularPermissions: boolean;
    auditLogRetentionDays: number;
  };
}
