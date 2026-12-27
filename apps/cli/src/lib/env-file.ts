import {
  readFileSync,
  writeFileSync,
  existsSync,
  chmodSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { isFileWritable, type ProjectAccess } from "./roles.js";

export type { ProjectAccess } from "./roles.js";

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const equalsIndex = line.indexOf("=");
    if (equalsIndex === -1) {
      continue;
    }

    const key = line
      .substring(0, equalsIndex)
      .trim()
      .replace(/^export\s+/, "");
    let value = line.substring(equalsIndex + 1);

    value = parseValue(value);

    if (isValidEnvKey(key)) {
      result[key] = value;
    }
  }

  return result;
}

function findClosingDoubleQuote(value: string): number {
  for (let i = 1; i < value.length; i++) {
    const char = value[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === '"') return i;
  }
  return -1;
}

/** In one pass: chained replaces turn an escaped backslash-n into a newline. */
function unescapeDoubleQuoted(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\" || i === inner.length - 1) {
      out += inner[i];
      continue;
    }
    const next = inner[++i];
    out +=
      next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
  }
  return out;
}

function parseValue(value: string): string {
  value = value.trim();

  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const closingIndex =
      quote === '"' ? findClosingDoubleQuote(value) : value.indexOf(quote, 1);
    if (closingIndex !== -1) {
      const inner = value.slice(1, closingIndex);
      return quote === '"' ? unescapeDoubleQuoted(inner) : inner;
    }
  }

  const commentIndex = value.indexOf(" #");
  if (commentIndex !== -1) {
    value = value.substring(0, commentIndex).trim();
  }

  return value;
}

export function isValidEnvKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

export function stringifyEnv(
  vars: Record<string, string>,
  options?: {
    sort?: boolean;
    comments?: Record<string, string>;
  }
): string {
  let keys = Object.keys(vars);

  if (options?.sort) {
    keys = keys.sort();
  }

  const lines: string[] = [];

  for (const key of keys) {
    const value = vars[key];

    if (options?.comments?.[key]) {
      lines.push(`# ${options.comments[key]}`);
    }

    const formattedValue = formatValue(value);
    lines.push(`${key}=${formattedValue}`);
  }

  return lines.join("\n") + "\n";
}

function formatValue(value: string): string {
  const needsQuotes =
    value.includes("\n") ||
    value.includes("\r") ||
    value.includes("\t") ||
    value.includes("\\") ||
    value.includes('"') ||
    value.includes("'") ||
    value.includes(" ") ||
    value.includes("#") ||
    value.startsWith(" ") ||
    value.endsWith(" ");

  if (!needsQuotes) {
    return value;
  }

  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");

  return `"${escaped}"`;
}

export function diffEnvVars(
  local: Record<string, string>,
  remote: Record<string, string>
): {
  added: Record<string, string>;
  removed: Record<string, string>;
  changed: Record<string, { local: string; remote: string }>;
  unchanged: string[];
} {
  const added: Record<string, string> = {};
  const removed: Record<string, string> = {};
  const changed: Record<string, { local: string; remote: string }> = {};
  const unchanged: string[] = [];

  for (const [key, value] of Object.entries(local)) {
    if (!(key in remote)) {
      added[key] = value;
    } else if (remote[key] !== value) {
      changed[key] = { local: value, remote: remote[key] };
    } else {
      unchanged.push(key);
    }
  }

  for (const [key, value] of Object.entries(remote)) {
    if (!(key in local)) {
      removed[key] = value;
    }
  }

  return { added, removed, changed, unchanged };
}

export function readEnvFile(filePath: string): Record<string, string> | null {
  if (!existsSync(filePath)) {
    return null;
  }

  const content = readFileSync(filePath, "utf-8");
  return parseEnvFile(content);
}

function atomicWriteFileSync(
  filePath: string,
  content: string,
  mode: number
): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf-8", mode });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) chmodSync(tmpPath, 0o600);
    } catch {}
    throw err;
  }
}

export function writeEnvFile(
  filePath: string,
  vars: Record<string, string>,
  options?: {
    sort?: boolean;
    comments?: Record<string, string>;
  }
): void {
  const content = stringifyEnv(vars, options);
  atomicWriteFileSync(filePath, content, 0o600);
}

export function getEnvPathForEnvironment(
  environment: string,
  directory: string = process.cwd()
): string {
  if (environment === "development") {
    return join(directory, ".env.local");
  }
  return join(directory, `.env.${environment}`);
}

/** Always owner-only: any other mode shows the secrets to everyone on the machine. */
export function applyFileProtection(
  filePath: string,
  access: ProjectAccess,
  protection: "auto" | "always" | "never" = "auto"
): void {
  if (!existsSync(filePath)) return;

  if (protection === "never") {
    chmodSync(filePath, 0o600);
    return;
  }

  if (protection === "always") {
    chmodSync(filePath, 0o400);
    return;
  }

  chmodSync(filePath, isFileWritable(access) ? 0o600 : 0o400);
}
