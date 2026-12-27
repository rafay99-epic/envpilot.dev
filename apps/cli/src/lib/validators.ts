import { z } from "zod";
import { invalidInput } from "./errors.js";

export const envKeySchema = z
  .string()
  .min(1, "Key cannot be empty")
  .max(256, "Key cannot exceed 256 characters")
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    "Key must start with a letter or underscore, followed by letters, numbers, or underscores"
  );

export const envValueSchema = z.string().max(65536, "Value cannot exceed 64KB");

export const environmentSchema = z.enum([
  "development",
  "staging",
  "production",
]);

type Environment = z.infer<typeof environmentSchema>;

export const projectSlugSchema = z
  .string()
  .min(1, "Slug cannot be empty")
  .max(128, "Slug cannot exceed 128 characters")
  .regex(
    /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/,
    "Slug must be lowercase alphanumeric with hyphens, cannot start or end with hyphen"
  );

export const urlSchema = z.url({ message: "Must be a valid URL" });

export const tokenSchema = z
  .string()
  .min(1, "Token cannot be empty")
  .regex(/^env_[A-Za-z0-9]{48}$/, "Invalid token format");

export function validateEnvVars(vars: Record<string, string>): {
  valid: Record<string, string>;
  invalid: Array<{ key: string; error: string }>;
} {
  const valid: Record<string, string> = {};
  const invalid: Array<{ key: string; error: string }> = [];

  for (const [key, value] of Object.entries(vars)) {
    const keyResult = envKeySchema.safeParse(key);
    const valueResult = envValueSchema.safeParse(value);

    if (!keyResult.success) {
      invalid.push({ key, error: keyResult.error.issues[0].message });
      continue;
    }

    if (!valueResult.success) {
      invalid.push({ key, error: valueResult.error.issues[0].message });
      continue;
    }

    valid[key] = value;
  }

  return { valid, invalid };
}

const ENVIRONMENT_ALIASES: Record<string, Environment> = {
  dev: "development",
  develop: "development",
  local: "development",
  stage: "staging",
  staging: "staging",
  prod: "production",
  production: "production",
  development: "development",
};

export function resolveEnvironment(env: string): Environment | null {
  const name = env.trim().toLowerCase();
  return Object.hasOwn(ENVIRONMENT_ALIASES, name)
    ? ENVIRONMENT_ALIASES[name]
    : null;
}

export const ENVIRONMENTS = ["development", "staging", "production"] as const;

export function pickEnvironment<T>(
  requested: string | undefined,
  fallback: T
): Environment | T {
  if (requested === undefined) return fallback;
  const environment = resolveEnvironment(requested);
  if (!environment) {
    throw invalidInput(
      `Unknown environment "${requested}". Use one of: ${ENVIRONMENTS.join(", ")}.`
    );
  }
  return environment;
}

export function validateEnvironment(env: string): boolean {
  return resolveEnvironment(env) !== null;
}

export function validateProjectSlug(slug: string): boolean {
  return projectSlugSchema.safeParse(slug).success;
}

export function validateUrl(url: string): boolean {
  return urlSchema.safeParse(url).success;
}

export function validateToken(token: string): boolean {
  return tokenSchema.safeParse(token).success;
}
