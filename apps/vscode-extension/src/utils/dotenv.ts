import * as fs from "fs/promises";
import * as path from "path";

const EXPANDING_TOOLS = [
  "next",
  "vite",
  "astro",
  "nuxt",
  "@sveltejs/kit",
  "@react-router/dev",
  "@remix-run/dev",
  "dotenv-expand",
  "@types/bun",
  "bun-types",
];

export function formatEnvValue(value: string, expandsDollar = false): string {
  const text = expandsDollar ? value.replace(/\$/g, "\\$") : value;
  if (!/[\s#"'`$\\]|[\x00-\x1f]/.test(value)) return text;

  if (!/["\\]/.test(value)) {
    return `"${text.replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
  }
  const hasOurComment = /^# Envpilot - /m.test(value);
  if (!hasOurComment && !value.includes("'")) return `'${text}'`;
  if (!hasOurComment && !value.includes("`")) return `\`${text}\``;
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
  return `"${escaped}"`;
}

export function toComment(text: string): string {
  return text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => `# ${line.replace(/^Envpilot - /, "Envpilot: ")}\n`)
    .join("");
}

export async function expandsDollarSigns(directory: string): Promise<boolean> {
  let usesTool: boolean | undefined;
  for (let dir = path.resolve(directory); ; dir = path.dirname(dir)) {
    const names = await fs.readdir(dir).catch((): string[] => []);
    if (names.includes("bun.lock") || names.includes("bun.lockb")) return true;
    if (names.includes("package.json")) {
      usesTool ??= await dependsOnExpandingTool(path.join(dir, "package.json"));
    }
    if (usesTool || names.includes(".git") || dir === path.dirname(dir)) {
      return usesTool ?? false;
    }
  }
}

async function dependsOnExpandingTool(manifestPath: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
    const names = new Set([
      ...Object.keys(manifest?.dependencies ?? {}),
      ...Object.keys(manifest?.devDependencies ?? {}),
    ]);
    return EXPANDING_TOOLS.some((tool) => names.has(tool));
  } catch {
    return false;
  }
}
