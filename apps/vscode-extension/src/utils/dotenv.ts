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
  if (!value.includes("'")) return `'${text}'`;
  if (!value.includes("`")) return `\`${text}\``;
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
  for (let dir = path.resolve(directory); ; dir = path.dirname(dir)) {
    try {
      const manifest = JSON.parse(
        await fs.readFile(path.join(dir, "package.json"), "utf-8")
      );
      const names = new Set([
        ...Object.keys(manifest?.dependencies ?? {}),
        ...Object.keys(manifest?.devDependencies ?? {}),
      ]);
      return EXPANDING_TOOLS.some((tool) => names.has(tool));
    } catch {
      if (dir === path.dirname(dir)) return false;
    }
  }
}
