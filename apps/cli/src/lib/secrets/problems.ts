export interface ForeignKey {
  key: string;
  environments: string[];
}

export type Problem =
  | { kind: "decrypt-failed"; keys: string[] }
  | { kind: "truncated"; limit: number }
  | { kind: "missing-required"; keys: string[] }
  | { kind: "scope-restricted" }
  | { kind: "other-environments"; keys: ForeignKey[] };

export function isBlocking(problem: Problem): boolean {
  switch (problem.kind) {
    case "decrypt-failed":
    case "truncated":
    case "missing-required":
      return true;
    case "scope-restricted":
    case "other-environments":
      return false;
  }
}

export function describeProblem(problem: Problem): string {
  switch (problem.kind) {
    case "decrypt-failed":
      return `${problem.keys.length} ${plural(problem.keys.length, "variable")} could not be decrypted and ${problem.keys.length === 1 ? "was" : "were"} not injected: ${list(problem.keys)}`;
    case "truncated":
      return `The server returned a capped result (limit ${problem.limit}). Some variables are missing from this set.`;
    case "missing-required":
      return `${problem.keys.length} required ${plural(problem.keys.length, "variable")} missing: ${list(problem.keys)}`;
    case "scope-restricted":
      return "Your role restricts which variables you can see, so some may be withheld.";
    case "other-environments":
      return `${problem.keys.length} ${plural(problem.keys.length, "variable")} not in this environment: ${list(problem.keys.map((k) => k.key))}`;
  }
}

export function checkRequired(
  composed: NodeJS.ProcessEnv,
  required: readonly string[]
): Extract<Problem, { kind: "missing-required" }> | null {
  const missing = required.filter((key) => {
    const value = composed[key];
    return value === undefined || value === "";
  });
  return missing.length > 0
    ? { kind: "missing-required", keys: missing }
    : null;
}

export function parseKeyList(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const keys = new Set<string>();
  for (const entry of raw) {
    for (const part of entry.split(",")) {
      const key = part.trim();
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

const MAX_LISTED = 5;

function list(keys: readonly string[]): string {
  const shown = keys.slice(0, MAX_LISTED).join(", ");
  const rest = keys.length - MAX_LISTED;
  return rest > 0 ? `${shown}, +${rest} more` : shown;
}

function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}
