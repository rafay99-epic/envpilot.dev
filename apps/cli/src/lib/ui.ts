import chalk from "chalk";
import { CLIError, ErrorCodes } from "./errors.js";
import { isJsonOutput } from "./json-output.js";
import ora, { type Ora } from "ora";
import { formatRoleLabel, normalizeOrgRole } from "./roles.js";

export function createSpinner(text: string): Ora {
  return ora({
    text,
    color: "cyan",
    // ora divides by the width to clear its lines, and would never finish.
    ...(process.stderr.columns === 0 ? { isEnabled: false } : {}),
  });
}

export async function withSpinner<T>(
  text: string,
  operation: () => Promise<T>,
  options?: {
    successText?: string;
    failText?: string;
  }
): Promise<T> {
  const spinner = createSpinner(text);
  spinner.start();

  try {
    const result = await operation();
    spinner.succeed(options?.successText ?? text);
    return result;
  } catch (error) {
    spinner.fail(options?.failText ?? text);
    throw error;
  }
}

function say(mark: string, message: string): void {
  (isJsonOutput() ? console.error : console.log)(mark, message);
}

export function success(message: string): void {
  say(chalk.green("✓"), message);
}

export function info(message: string): void {
  say(chalk.blue("ℹ"), message);
}

export function warning(message: string): void {
  say(chalk.yellow("⚠"), message);
}

export function error(message: string): void {
  say(chalk.red("✗"), message);
}

export function header(text: string): void {
  console.log();
  console.log(chalk.bold(text));
  console.log(chalk.dim("─".repeat(text.length)));
}

export function table(
  data: Array<Record<string, string | number | boolean | undefined>>,
  columns: Array<{ key: string; header: string; width?: number }>
): void {
  if (data.length === 0) {
    console.log(chalk.dim("No data to display"));
    return;
  }

  const widths = columns.map((col) => {
    const headerWidth = col.header.length;
    const maxDataWidth = Math.max(
      ...data.map((row) => String(row[col.key] ?? "").length)
    );
    return col.width ?? Math.max(headerWidth, maxDataWidth);
  });

  const headerLine = columns
    .map((col, i) => col.header.padEnd(widths[i]))
    .join("  ");
  console.log(chalk.bold(headerLine));
  console.log(chalk.dim("─".repeat(headerLine.length)));

  for (const row of data) {
    const line = columns
      .map((col, i) => String(row[col.key] ?? "").padEnd(widths[i]))
      .join("  ");
    console.log(line);
  }
}

export function keyValue(pairs: Array<[string, string | undefined]>): void {
  const maxKeyLength = Math.max(...pairs.map(([key]) => key.length));

  for (const [key, value] of pairs) {
    const paddedKey = key.padEnd(maxKeyLength);
    console.log(`${chalk.dim(paddedKey)}  ${value ?? chalk.dim("(not set)")}`);
  }
}

export function diff(
  added: Record<string, string>,
  removed: Record<string, string>,
  changed: Record<string, { local: string; remote: string }>
): void {
  if (
    Object.keys(added).length === 0 &&
    Object.keys(removed).length === 0 &&
    Object.keys(changed).length === 0
  ) {
    console.log(chalk.dim("No changes"));
    return;
  }

  for (const [key, value] of Object.entries(added)) {
    console.log(chalk.green(`+ ${key}=${maskValue(value)}`));
  }

  for (const [key, value] of Object.entries(removed)) {
    console.log(chalk.red(`- ${key}=${maskValue(value)}`));
  }

  for (const [key, { local, remote }] of Object.entries(changed)) {
    console.log(chalk.red(`- ${key}=${maskValue(remote)}`));
    console.log(chalk.green(`+ ${key}=${maskValue(local)}`));
  }
}

export function maskValue(value: string): string {
  return value ? `•••• (${value.length} chars)` : "(empty)";
}

export function line(): void {
  console.log(chalk.dim("─".repeat(50)));
}

export function blank(): void {
  console.log();
}

export function formatRole(role: string | null | undefined): string {
  const label = formatRoleLabel(role);
  switch (normalizeOrgRole(role)) {
    case "owner":
      return chalk.green(label);
    case "project_manager":
      return chalk.magenta(label);
    case "team_lead":
      return chalk.blue(label);
    case "developer":
      return chalk.yellow(label);
    default:
      return label;
  }
}

export function roleNotice(role: string | null | undefined): void {
  if (normalizeOrgRole(role) === "developer") {
    console.log(
      chalk.yellow(
        "  You have Developer access. You can read the variables assigned to you and write only those you hold a write grant for; keys without a grant are skipped, not queued for approval."
      )
    );
  }
}

export function formatProjectRole(role: string | null | undefined): string {
  if (role === undefined || role === null || role === "") {
    return chalk.dim("-");
  }
  return formatRole(role);
}

export function projectRoleNotice(role: string | null | undefined): void {
  if (normalizeOrgRole(role) === "developer") {
    console.log(
      chalk.yellow(
        "  You have Developer access to this project. You can only see variables you have been granted, and your assignment may exclude some environments such as production."
      )
    );
  }
}

export function severalOrganizations(
  organizations: readonly { _id: string; slug?: string }[]
): CLIError {
  return new CLIError(
    "You are in several organizations. Say which one.",
    ErrorCodes.NEEDS_INPUT,
    passOneOf("-o", organizations)
  );
}

export function passOneOf(
  flag: string,
  items: readonly { _id: string; slug?: string }[]
): string {
  return `Pass ${flag} with one of: ${items.map((item) => item.slug || item._id).join(", ")}.`;
}

export function projectChoices<
  T extends { _id: string; name: string; slug?: string },
>(projects: readonly T[]): Array<{ name: string; value: string }> {
  const seen = new Map<string, number>();
  for (const project of projects) {
    const key = project.name || project.slug || project._id;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return projects.map((project) => {
    const label = project.name || project.slug || project._id;
    const ambiguous = (seen.get(label) ?? 0) > 1 && project.slug;
    return {
      name: ambiguous ? `${label} ${chalk.dim(project.slug)}` : label,
      value: project._id,
    };
  });
}
