import type { Command } from "commander";
import { loginCommand } from "../commands/login.js";
import { initCommand } from "../commands/init.js";
import { projectsCommand } from "../commands/projects.js";
import { pullCommand } from "../commands/pull.js";
import { pushCommand } from "../commands/push.js";
import { switchCommand } from "../commands/switch.js";
import { listCommand } from "../commands/list.js";
import { configCommand } from "../commands/config.js";
import { logoutCommand } from "../commands/logout.js";
import { unlinkCommand } from "../commands/unlink.js";
import { syncCommand } from "../commands/sync.js";
import { usageCommand } from "../commands/usage.js";
import { whoamiCommand } from "../commands/whoami.js";
import { accountsCommand } from "../commands/accounts.js";
import { filesCommand } from "../commands/files.js";
import { runCommand } from "../commands/run.js";
import { createManCommand } from "../commands/man.js";
import { createUICommand } from "../commands/ui.js";
import { requestCommand } from "../commands/request.js";
import { requestsCommand } from "../commands/requests.js";
import { secretsCommand } from "../commands/secrets.js";
import { doctorCommand } from "../commands/doctor.js";
import { exportCommand } from "../commands/export.js";

export type CommandCategory =
  "Get Started" | "Sync" | "Browse" | "Project" | "Account";

export interface CLICommandDefinition {
  id: string;
  title: string;
  category: CommandCategory;
  description: string;
  argv: string[];
  aliases?: string[][];
  args?: string;
  examples: string[][];
  websiteSurface: string;
  notes: string[];
  keywords: string[];
  topLevel?: boolean;
  createCommand?: () => Command;
}

export function formatArgv(argv: string[]): string {
  return ["envpilot", ...argv].join(" ").trim();
}

function matchesArgv(argv: string[], normalized: string): boolean {
  return (
    formatArgv(argv).toLowerCase() === normalized ||
    argv.join(" ").toLowerCase() === normalized
  );
}

const COMMAND_CATALOG: CLICommandDefinition[] = [
  {
    id: "open",
    title: "Open interactive UI",
    category: "Get Started",
    description:
      "Open the Ink-powered terminal dashboard for discovering and running commands.",
    argv: [],
    aliases: [["ui"], ["dashboard"]],
    examples: [[], ["ui"], ["dashboard"]],
    websiteSurface:
      "Terminal-first dashboard aligned with the same auth, project, and variable surfaces as the website.",
    notes: [
      "This is the default when you run `envpilot` with no subcommand.",
      "Supports search, keyboard navigation, and command launch.",
    ],
    keywords: ["dashboard", "tui", "ink", "interactive"],
    topLevel: true,
  },
  {
    id: "ui",
    title: "Interactive UI command",
    category: "Get Started",
    description: "Open the interactive Ink-powered terminal UI.",
    argv: ["ui"],
    aliases: [["dashboard"]],
    examples: [["ui"], ["dashboard"]],
    websiteSurface:
      "First-class parsed command that launches the same Ink dashboard as bare `envpilot`.",
    notes: [
      "Use this when you want the UI explicitly instead of relying on the default no-arg launcher.",
    ],
    keywords: ["dashboard", "tui", "ink"],
    topLevel: true,
    createCommand: createUICommand,
  },
  {
    id: "sync",
    title: "Sync project",
    category: "Sync",
    description:
      "Authenticate, select a project, pull variables, and set up local protection in one flow.",
    argv: ["sync"],
    args: "[--organization <id>] [--project <id>] [--env <environment>]",
    examples: [["sync"], ["sync", "--env", "production"]],
    websiteSurface:
      "Uses the website CLI auth, organizations, projects, and variables endpoints.",
    notes: [
      "Best first-run workflow for local setup.",
      "Reuses the existing login, init, and pull logic under the hood.",
    ],
    keywords: ["login", "auth", "pull", "setup", "bootstrap"],
    topLevel: true,
    createCommand: () => syncCommand,
  },
  {
    id: "man",
    title: "Manual page",
    category: "Get Started",
    description:
      "Show the CLI manual page with commands, workflows, and security guidance.",
    argv: ["man"],
    args: "[command]",
    examples: [["man"], ["man", "pull"]],
    websiteSurface:
      "Documents the implemented CLI surface from the same catalog used by the TUI and command registration.",
    notes: [
      "Use this to see the supported command set.",
      "Supports per-command manual sections.",
    ],
    keywords: ["manual", "docs", "help", "reference"],
    topLevel: true,
    createCommand: () => createManCommand(getTopLevelCommandCatalog()),
  },
  {
    id: "login",
    title: "Login",
    category: "Get Started",
    description: "Authenticate the CLI against the Envpilot web app.",
    argv: ["login"],
    args: "[--api-url <url>] [--no-browser]",
    examples: [["login"], ["login", "--no-browser"]],
    websiteSurface: "Maps to `/api/cli/auth` and the `/cli/auth` browser flow.",
    notes: [
      "Opens the web authentication page by default.",
      "Required before organization or project commands will work.",
    ],
    keywords: ["signin", "authenticate", "browser"],
    topLevel: true,
    createCommand: () => loginCommand,
  },
  {
    id: "init",
    title: "Initialize directory",
    category: "Get Started",
    description:
      "Link the current directory to a project and choose a default environment.",
    argv: ["init"],
    args: "[--organization <id>] [--project <id>] [--env <environment>]",
    examples: [["init"], ["init", "--add"]],
    websiteSurface:
      "Uses website-backed organization and project selection before writing local config.",
    notes: [
      "Creates or updates the local `.envpilot` file.",
      "Supports linking multiple projects with `--add`.",
    ],
    keywords: ["link", "directory", "project", "environment"],
    topLevel: true,
    createCommand: () => initCommand,
  },
  {
    id: "projects-create",
    title: "Create project",
    category: "Get Started",
    description: "Create a project and link this directory to it.",
    argv: ["projects", "create"],
    args: "<name> [--organization <id-or-slug>] [--slug <slug>] [--description <text>] [--env <environment>] [--no-link] [--json]",
    examples: [
      ["projects", "create", "My App"],
      ["projects", "create", "My App", "--organization", "acme", "--json"],
    ],
    websiteSurface:
      "Same rules as New Project in the dashboard: role, plan limit, unique slug.",
    notes: [
      "Links the directory unless it is already linked, or with `--no-link`.",
      "With `--json` it never prompts, so agents and scripts can use it.",
    ],
    keywords: ["new", "create", "project", "agent"],
  },
  {
    id: "projects",
    title: "Projects",
    category: "Project",
    description: "Create projects.",
    argv: ["projects"],
    examples: [["projects", "create", "My App"]],
    websiteSurface: "Mirrors project creation in the dashboard.",
    notes: ["`envpilot list projects` lists the ones you have."],
    keywords: ["project", "create"],
    topLevel: true,
    createCommand: () => projectsCommand,
  },
  {
    id: "pull",
    title: "Pull variables",
    category: "Sync",
    description:
      "Download project variables into a local file or export format.",
    argv: ["pull"],
    args: "[--env <environment>] [--file <path>] [--format <format>]",
    examples: [["pull"], ["pull", "--env", "staging", "--dry-run"]],
    websiteSurface: "Maps to `/api/cli/variables` for read access.",
    notes: [
      "Supports `.env`, JSON, YAML, Vercel, Netlify, AWS, and Docker Compose formats.",
      "Can pull the active linked project or all linked projects.",
    ],
    keywords: ["download", "export", "variables", "env"],
    topLevel: true,
    createCommand: () => pullCommand,
  },
  {
    id: "push",
    title: "Push variables",
    category: "Sync",
    description:
      "Upload local variables back to Envpilot, writing only the keys you have access to.",
    argv: ["push"],
    args: "[--env <environment>] [--file <path>] [--merge|--replace]",
    examples: [["push"], ["push", "--replace"]],
    websiteSurface:
      "Maps to `/api/cli/variables` and `/api/cli/variables/bulk` for writes.",
    notes: [
      "Owners, project managers, and team leads write across the project; developers write only the variables they hold a write grant for.",
      "Keys you cannot write are skipped — push does not create approval requests.",
      "Compares local and remote variables before applying changes.",
    ],
    keywords: ["upload", "bulk", "merge", "replace"],
    topLevel: true,
    createCommand: () => pushCommand,
  },
  {
    id: "request",
    title: "Request a new variable",
    category: "Sync",
    description:
      "Submit a request to create a new environment variable for review (developers only).",
    argv: ["request"],
    args: "[--project <name-or-id>]",
    examples: [["request"], ["request", "--project", "api"]],
    websiteSurface: "Maps to `/api/cli/variable-requests` (POST).",
    notes: [
      "Only assigned developers can submit requests — owners, project managers, and team leads create variables directly.",
      "Environment choices are limited to the developer's assigned environment scope.",
      "An owner, project manager, or team lead must approve the request before the variable is created.",
    ],
    keywords: ["request", "approval", "developer", "create"],
    topLevel: true,
    createCommand: () => requestCommand,
  },
  {
    id: "requests",
    title: "List and review variable requests",
    category: "Browse",
    description:
      "List variable requests, or approve/reject/cancel them without leaving the terminal.",
    argv: ["requests"],
    args: "[list] [--project <p>] [--status <s>] [--json] | approve <id> [--value <v>|--value-stdin] [--reason <t>] | reject <id> [--reason <t>] | cancel <id>",
    examples: [
      ["requests"],
      ["requests", "--status", "pending"],
      ["requests", "approve", "<id>"],
      ["requests", "approve", "<id>", "--value", "sk_live_…"],
      ["requests", "reject", "<id>", "--reason", "use the shared key"],
      ["requests", "cancel", "<id>"],
    ],
    websiteSurface: "Convex features/variables/requests (review/cancel).",
    notes: [
      "Reviewers (owner, assigned project manager/team lead) see every request; developers see only their own.",
      "--status/--json apply to listing only; --value/--value-stdin/--reason apply to review subcommands only.",
      "Approving a machine (valueless) request prompts MASKED for the value; --value-stdin reads it from stdin for CI (keeps it out of argv), --value is a last resort that lands in shell history.",
      "Get the <id> from the ID column of `envpilot requests`.",
    ],
    keywords: ["requests", "approval", "review", "approve", "reject", "cancel"],
    topLevel: true,
    createCommand: () => requestsCommand,
  },
  {
    id: "secrets",
    title: "Set or delete a single secret",
    category: "Sync",
    description:
      "Change one secret without pull/edit/push. Two-step by default: key first, value prompted MASKED (never in shell history).",
    argv: ["secrets"],
    aliases: [["var"]],
    args: "set [<key>|<key=value>] [-e <env>] [-p <project>] [-d <text>] [--sensitive] [--all-envs] | rm <key> [-e <env>] [-p <project>] [--yes]",
    examples: [
      ["secrets", "set"],
      ["secrets", "set", "STRIPE_SECRET_KEY", "--env", "production"],
      ["secrets", "set", "API_URL=https://api.example.com"],
      ["secrets", "rm", "OLD_FLAG", "--env", "staging", "--yes"],
    ],
    websiteSurface: "Convex features/variables (bulk upsert / remove).",
    notes: [
      "Interactive by default: the key is validated first, then the value is prompted masked so it never lands in shell history — KEY=VALUE inline is for CI and prints a history warning.",
      "Role-aware: direct-write roles set immediately; request-only roles are offered the request workflow instead (a reviewer approves with `requests approve`).",
      "Plan limits are enforced server-side and reported readably; check `envpilot usage` for your tier.",
      "set upserts one key in one environment (merge); updating a value shared across environments requires confirmation (--all-envs non-interactively).",
      "rm on a single-environment secret moves it to trash (recoverable from the dashboard); on a shared secret it only removes THIS environment — the value stays live in the others.",
      "`envpilot var …` still works as an alias.",
    ],
    keywords: ["secrets", "var", "set", "delete", "remove", "variable", "edit"],
    topLevel: true,
    createCommand: () => secretsCommand,
  },
  {
    id: "run",
    title: "Run command with secrets",
    category: "Sync",
    description:
      "Inject project secrets into a child process without writing a .env file (envpilot run -- bun dev).",
    argv: ["run"],
    args: "[--env <environment>] [--project <name-or-id>] [--require <keys>] [--preserve-env <keys>] [--no-heal] [--mount <path>] [--allow-partial] [--shell] [--print] -- <command> [args...]",
    examples: [
      ["run", "--", "bun", "dev"],
      ["run", "--env", "production", "--", "node", "server.js"],
      ["run", "--project", "api", "--", "pnpm", "test"],
      ["run", "--print"],
      ["run", "--require", "DATABASE_URL,API_KEY", "--", "bun", "dev"],
      ["run", "--preserve-env", "PORT,DEBUG", "--", "bun", "dev"],
      ["run", "--mount", ".env", "--", "docker", "compose", "up"],
    ],
    websiteSurface:
      "Reads variable values through the Convex vault action (features/variables/values:pullValues).",
    notes: [
      "Use `--` to separate envpilot flags from the command to execute.",
      "Refuses to start when a variable failed to decrypt, the server capped its read, or a --require key is missing. Pass --allow-partial to override.",
      "Secrets override existing shell vars by default; --preserve-env <keys> pins individual keys to your shell value.",
      "A NODE_OPTIONS shim re-delivers secrets to Node children, so wrappers that filter the environment (Turborepo strict mode, for one) cannot silently drop them. Disable with --no-heal.",
      "The command is spawned WITHOUT a shell so arguments pass through verbatim; cross-spawn resolves .cmd/.exe on Windows. Pass --shell to opt into shell semantics.",
      "SIGTERM and SIGHUP are forwarded to the child. SIGINT and SIGQUIT are not, because the terminal already delivers them to the whole foreground process group.",
      "Use --print to inspect what would be injected without executing anything.",
    ],
    keywords: [
      "run",
      "exec",
      "spawn",
      "inject",
      "secrets",
      "env",
      "ephemeral",
      "no-file",
      "doppler",
      "heal",
      "mount",
      "require",
    ],
    topLevel: true,
    createCommand: () => runCommand,
  },
  {
    id: "doctor",
    title: "Diagnose secret delivery",
    category: "Get Started",
    description:
      "Check that this machine, this repo and this project can actually deliver secrets to your app, and name the broken link when they cannot.",
    argv: ["doctor"],
    args: "[--project <name-or-id>] [--env <environment>] [--json] [--fix]",
    examples: [
      ["doctor"],
      ["doctor", "--env", "production"],
      ["doctor", "--json"],
      ["doctor", "--fix"],
    ],
    websiteSurface:
      "Read-only. Combines local repo inspection with the same resolve path `run` uses.",
    notes: [
      "Checks identity, project link, server reachability, the resolved secret set, delivery, and hygiene.",
      "The delivery group statically scans turbo.json, docker-compose.yml, package.json scripts and Procfile for wrappers that filter the environment. That is the only way to catch a wrapper nested several levels below the command you typed.",
      "Runs the delivery and hygiene groups even when signed out, so it is useful before login.",
      "Exits 1 when any check fails and 2 when you are not signed in, so it works as a CI gate. --json emits the same tree as structured data.",
      "--fix only applies repairs to files the CLI owns (.gitignore, the run cache). It never edits turbo.json, docker-compose.yml or package.json.",
      "Never prints secret values, only key names and counts.",
    ],
    keywords: [
      "doctor",
      "diagnose",
      "check",
      "verify",
      "health",
      "debug",
      "troubleshoot",
    ],
    topLevel: true,
    createCommand: () => doctorCommand,
  },
  {
    id: "export",
    title: "Print secrets to stdout",
    category: "Sync",
    description:
      'Print secrets for eval or redirection (eval "$(envpilot export)").',
    argv: ["export"],
    args: "[--env <environment>] [--project <name-or-id>] [--organization <id>] [--format <format>] [--allow-partial] [--no-cache]",
    examples: [
      ["export"],
      ["export", "--format", "env"],
      ["export", "--env", "production", "--format", "json"],
    ],
    websiteSurface:
      "Reads variable values through the Convex vault action (features/variables/values:pullValues).",
    notes: [
      'eval "$(envpilot export)" loads secrets into your CURRENT shell, which survives every wrapper because your shell is the process holding them.',
      "Secrets then live in your shell for the whole session and are inherited by everything you start from it. Right for CI and one-off shells, wrong as a daily default; prefer `envpilot run`.",
      "stdout carries only the payload. Warnings go to stderr so eval stays clean.",
      "Refuses to emit an incomplete set unless --allow-partial is passed.",
    ],
    keywords: ["export", "eval", "shell", "stdout", "source", "dotenv"],
    topLevel: true,
    createCommand: () => exportCommand,
  },
  {
    id: "list",
    title: "List resources",
    category: "Browse",
    description:
      "List organizations, projects, variables, or linked projects from the terminal.",
    argv: ["list"],
    args: "[resource]",
    examples: [["list"], ["list", "projects"], ["list", "variables"]],
    websiteSurface:
      "Uses the CLI organizations, projects, and variables endpoints depending on the selected resource.",
    notes: [
      "Default resource is `projects`.",
      "Use `linked` to inspect local `.envpilot` project links.",
    ],
    keywords: ["browse", "organizations", "projects", "variables", "linked"],
    topLevel: true,
    createCommand: () => listCommand,
  },
  {
    id: "list-organizations",
    title: "List organizations",
    category: "Browse",
    description: "List organizations available to the current user.",
    argv: ["list", "organizations"],
    aliases: [["list", "orgs"]],
    examples: [
      ["list", "organizations"],
      ["list", "orgs", "--json"],
    ],
    websiteSurface: "Maps to `/api/cli/organizations`.",
    notes: ["Useful for discovering organization IDs and roles."],
    keywords: ["orgs", "organizations", "roles"],
  },
  {
    id: "list-projects",
    title: "List projects",
    category: "Browse",
    description: "Browse projects in the active organization.",
    argv: ["list", "projects"],
    args: "[--organization <id>] [--json]",
    examples: [
      ["list", "projects"],
      ["list", "projects", "-o", "acme"],
      ["list", "projects", "--json"],
    ],
    websiteSurface: "Maps to `/api/cli/projects`.",
    notes: [
      "Shows project roles when available.",
      "Useful for selecting project IDs for automation and scripts.",
    ],
    keywords: ["browse", "projects", "organization"],
  },
  {
    id: "list-variables",
    title: "List variables",
    category: "Browse",
    description:
      "Inspect variables for a project with environment and tag filtering.",
    argv: ["list", "variables"],
    aliases: [["list", "vars"]],
    args: "[--project <id>] [--env <environment>] [--tag <name>]",
    examples: [
      ["list", "variables"],
      ["list", "variables", "--env", "production", "--show-values"],
    ],
    websiteSurface: "Maps to `/api/cli/variables`.",
    notes: [
      "Values are masked by default.",
      "Designed to mirror the web app’s searchable variable surface.",
    ],
    keywords: ["vars", "keys", "filter", "tags"],
  },
  {
    id: "list-linked",
    title: "List linked projects",
    category: "Browse",
    description: "Show projects linked in the current directory.",
    argv: ["list", "linked"],
    examples: [["list", "linked"]],
    websiteSurface: "Local `.envpilot` configuration inspection.",
    notes: ["Shows the active linked project and environment mapping."],
    keywords: ["linked", "local", "project-config"],
  },
  {
    id: "switch",
    title: "Switch active target",
    category: "Project",
    description:
      "Switch the active organization, project, environment, or linked project.",
    argv: ["switch"],
    args: "[--organization <id>] [--project <id>] [--env <environment>] [--active <name-or-id>]",
    examples: [
      ["switch", "--env", "production"],
      ["switch", "--active", "api"],
    ],
    websiteSurface:
      "Works against the same organization/project inventory returned by website APIs.",
    notes: [
      "Updates local CLI state without rewriting the whole project config.",
      "Supports both linked projects and remote project lookup.",
    ],
    keywords: ["active", "target", "environment", "organization"],
    topLevel: true,
    createCommand: () => switchCommand,
  },
  {
    id: "usage",
    title: "Usage and limits",
    category: "Browse",
    description:
      "Inspect current plan usage and feature availability for the active organization.",
    argv: ["usage"],
    args: "[--organization <id>] [--json]",
    examples: [["usage"], ["usage", "--json"]],
    websiteSurface: "Maps to `/api/cli/usage` and `/api/cli/tier`.",
    notes: [
      "Shows project, member, and variable limits.",
      "Useful for CLI feature-gate troubleshooting.",
    ],
    keywords: ["plan", "limits", "billing", "tier"],
    topLevel: true,
    createCommand: () => usageCommand,
  },
  {
    id: "whoami",
    title: "Current identity",
    category: "Account",
    description:
      "Show the authenticated user, API target, and current active CLI context.",
    argv: ["whoami"],
    args: "[--json]",
    examples: [["whoami"], ["whoami", "--json"]],
    websiteSurface:
      "Uses the same website CLI auth identity endpoint exposed to the terminal client.",
    notes: [
      "Validates the current access token against the website.",
      "Useful for debugging stale auth or wrong API URL targets.",
    ],
    keywords: ["user", "identity", "session", "auth"],
    topLevel: true,
    createCommand: () => whoamiCommand,
  },
  {
    id: "accounts",
    title: "Manage accounts",
    category: "Account",
    description:
      "List authenticated accounts and switch or remove them without logging out.",
    argv: ["accounts"],
    args: "[list [--json]|switch <identifier>|remove <identifier>]",
    examples: [
      ["accounts"],
      ["accounts", "switch", "you@example.com"],
      ["accounts", "remove", "you@example.com"],
    ],
    websiteSurface:
      "Local multi-account state — each `envpilot login` adds an account instead of replacing the current session.",
    notes: [
      "Identifiers can be an account id or the account's email (case-insensitive).",
      "Switching accounts does not log anyone out; use `envpilot logout` to remove the active session.",
    ],
    keywords: ["accounts", "multi-account", "switch", "remove", "identity"],
    topLevel: true,
    createCommand: () => accountsCommand,
  },
  {
    id: "files",
    title: "Files",
    category: "Project",
    description:
      "Manage secret files — keystores, SSH keys, certificates, and service-account JSON — that cannot live in a .env.",
    argv: ["files"],
    args: "[list [--json]|status [--json]|pull|add <file>|get <path>|rm <path>]",
    examples: [
      ["files", "list"],
      ["files", "status"],
      ["files", "pull"],
      [
        "files",
        "add",
        "./upload.jks",
        "--path",
        "android/app/upload.jks",
        "-e",
        "production",
      ],
    ],
    websiteSurface:
      "Project → Files in the dashboard. Each file carries a destination path and mode, so a fresh clone materialises everything the build needs.",
    notes: [
      "`list` and `status` are metadata-only: nothing is decrypted and no download is recorded.",
      "`pull` refuses to overwrite a local file that differs from the server unless you pass --force.",
      "Pulled paths are added to .gitignore before the files are written.",
      "Every download of file contents is audited.",
    ],
    keywords: [
      "files",
      "keystore",
      "ssh",
      "certificate",
      "jks",
      "p12",
      "secret files",
    ],
    topLevel: true,
    createCommand: () => filesCommand,
  },
  {
    id: "config",
    title: "Config",
    category: "Account",
    description:
      "Inspect or update local CLI configuration such as the active API URL.",
    argv: ["config"],
    args: "[list [--json]|get|set|path|reset [--yes]]",
    examples: [["config"], ["config", "path"]],
    websiteSurface:
      "Local-only state for the CLI shell, pointing at the same website backend.",
    notes: [
      "Useful for local development against non-production API URLs.",
      "Shows both global and project-level config paths.",
    ],
    keywords: ["settings", "path", "api", "state"],
    topLevel: true,
    createCommand: () => configCommand,
  },
  {
    id: "logout",
    title: "Logout",
    category: "Account",
    description: "Revoke the current CLI session and clear local auth state.",
    argv: ["logout"],
    examples: [["logout"]],
    websiteSurface: "Maps to `/api/cli/auth?action=revoke`.",
    notes: [
      "Best way to reset a stale CLI session cleanly.",
      "Clears local tokens even if the revoke call fails.",
    ],
    keywords: ["signout", "revoke", "session"],
    topLevel: true,
    createCommand: () => logoutCommand,
  },
  {
    id: "unlink",
    title: "Unlink project",
    category: "Project",
    description:
      "Remove a linked project from the current directory without deleting local env files.",
    argv: ["unlink"],
    args: "[project] [--force]",
    examples: [["unlink"], ["unlink", "api", "--force"]],
    websiteSurface:
      "Local project-link management for website-backed projects.",
    notes: [
      "Updates `.envpilot` and active-project state.",
      "Leaves existing `.env` files on disk.",
    ],
    keywords: ["remove", "disconnect", "local"],
    topLevel: true,
    createCommand: () => unlinkCommand,
  },
];

export function getCommandCatalog(): CLICommandDefinition[] {
  return COMMAND_CATALOG;
}

// Cached once — the catalog is static for the lifetime of the process.
let _topLevelCache: CLICommandDefinition[] | null = null;

export function getTopLevelCommandCatalog(): CLICommandDefinition[] {
  if (!_topLevelCache) {
    _topLevelCache = COMMAND_CATALOG.filter((command) => command.topLevel);
  }
  return _topLevelCache;
}

export const CLI_COMMAND_COUNT = getTopLevelCommandCatalog().length;

export function findCommandDefinition(
  commandIdOrName?: string
): CLICommandDefinition | undefined {
  if (!commandIdOrName) {
    return undefined;
  }

  const normalized = commandIdOrName.trim().toLowerCase();

  return COMMAND_CATALOG.find((command) => {
    if (command.id.toLowerCase() === normalized) {
      return true;
    }

    if (matchesArgv(command.argv, normalized)) {
      return true;
    }

    return command.aliases?.some((alias) => matchesArgv(alias, normalized));
  });
}
