/**
 * The platform's environment names.
 *
 * Several modules still carry their own copy of this triple. New code should
 * import it from here.
 */
export const VALID_ENVIRONMENTS = [
  "development",
  "staging",
  "production",
] as const;

export type EnvironmentName = (typeof VALID_ENVIRONMENTS)[number];

export function isValidEnvironment(value: string): value is EnvironmentName {
  return (VALID_ENVIRONMENTS as readonly string[]).includes(value);
}

/** The names in `values` that are not environments. Matching is exact. */
export function unknownEnvironments(values: readonly string[]): string[] {
  return values.filter((value) => !isValidEnvironment(value));
}

export const ENVIRONMENT_LIST_TEXT = VALID_ENVIRONMENTS.join(", ");
