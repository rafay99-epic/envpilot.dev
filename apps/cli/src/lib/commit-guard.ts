import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  unlinkSync,
  realpathSync,
  renameSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { execSync } from "node:child_process";

/**
 * Atomically write a hook file with the given mode: write a sibling temp file,
 * set its mode, then rename it into place. Prevents a crash from leaving a
 * truncated (and possibly executable) pre-commit hook behind.
 */
function atomicWriteFileSync(
  filePath: string,
  content: string,
  mode: number
): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf-8");
    chmodSync(tmpPath, mode);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

const HOOK_START_MARKER = "# ENVPILOT_GUARD_START";
const HOOK_END_MARKER = "# ENVPILOT_GUARD_END";

const HOOK_BLOCK = `${HOOK_START_MARKER} - Do not remove. Installed by Envpilot CLI.
ENV_FILES=$(git diff --cached --name-only | grep -E '(^|/)\\.env($|\\.)' | grep -vE '\\.(example|sample|template|dist)$' || true)
if [ -n "$ENV_FILES" ]; then
  echo ""
  echo "\\033[1;31mERROR:\\033[0m Envpilot commit guard blocked this commit."
  echo ""
  echo "The following .env files were staged:"
  echo "$ENV_FILES" | while IFS= read -r f; do echo "  - $f"; done
  echo ""
  echo "Remove them with: git reset HEAD <file>"
  echo "To bypass (not recommended): git commit --no-verify"
  exit 1
fi
${HOOK_END_MARKER}`;

/**
 * Walk up from startDir looking for a .git directory.
 */
export function findGitRoot(startDir?: string): string | null {
  let dir = startDir || process.cwd();

  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = resolve(dir, "..");
    if (parent === dir) {
      return null; // reached filesystem root
    }
    dir = parent;
  }
}

/**
 * Resolve the actual .git directory, handling worktrees.
 * In a worktree, .git is a file like: "gitdir: /path/to/real/.git/worktrees/name"
 */
function resolveGitDir(repoRoot: string): string {
  const gitPath = join(repoRoot, ".git");

  try {
    const stat = statSync(gitPath);
    if (stat.isDirectory()) {
      return gitPath;
    }
  } catch {
    return gitPath;
  }

  // .git is a file — read the gitdir pointer
  try {
    const content = readFileSync(gitPath, "utf-8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/);
    if (match) {
      const gitdir = resolve(repoRoot, match[1]);
      // For worktrees, hooks live in the main repo's hooks dir, not the worktree's
      // The common dir is two levels up from .git/worktrees/<name>
      const commonDir = resolve(gitdir, "..", "..");
      if (existsSync(join(commonDir, "hooks")) || existsSync(commonDir)) {
        return commonDir;
      }
      return gitdir;
    }
  } catch {
    // Fall through
  }

  return gitPath;
}

/**
 * Resolve the hooks directory for a git repo.
 */
function getHooksDir(repoRoot: string): string {
  try {
    const customPath = execSync("git config core.hooksPath", {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();

    if (customPath) {
      return resolve(repoRoot, customPath);
    }
  } catch {
    // No custom hooks path configured
  }

  const gitDir = resolveGitDir(repoRoot);
  return join(gitDir, "hooks");
}

/**
 * Put our marked block in a hook file, keeping whatever else is there. Running
 * it again replaces the block instead of adding a second one.
 */
function upsertHookBlock(
  hookPath: string,
  { start, end, block }: { start: string; end: string; block: string }
): "installed" | "updated" {
  mkdirSync(dirname(hookPath), { recursive: true });
  let existing = "";
  try {
    existing = readFileSync(hookPath, "utf-8");
  } catch {
    // File doesn't exist
  }

  const startIdx = existing.indexOf(start);
  const endIdx = existing.indexOf(end);
  if (startIdx !== -1 && endIdx !== -1) {
    const updated =
      existing.substring(0, startIdx) +
      block +
      existing.substring(endIdx + end.length);
    atomicWriteFileSync(hookPath, updated, 0o755);
    return "updated";
  }

  const content = existing.trim()
    ? existing.trimEnd() + "\n\n" + block + "\n"
    : "#!/bin/sh\n\n" + block + "\n";
  atomicWriteFileSync(hookPath, content, 0o755);
  return "installed";
}

/**
 * Install the Envpilot pre-commit guard hook.
 */
export function installCommitGuard(repoRoot?: string): {
  installed: boolean;
  hookPath: string | null;
  message: string;
} {
  const root = repoRoot || findGitRoot();
  if (!root) {
    return {
      installed: false,
      hookPath: null,
      message: "Not a git repository",
    };
  }

  try {
    const hookPath = join(getHooksDir(root), "pre-commit");
    const change = upsertHookBlock(hookPath, {
      start: HOOK_START_MARKER,
      end: HOOK_END_MARKER,
      block: HOOK_BLOCK,
    });
    return {
      installed: true,
      hookPath,
      message: `Pre-commit hook ${change}`,
    };
  } catch (err) {
    return {
      installed: false,
      hookPath: null,
      message: `Failed to install hook: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ── Worktree hook ───────────────────────────────────────────────────────────

const WORKTREE_START_MARKER = "# ENVPILOT_WORKTREE_START";
const WORKTREE_END_MARKER = "# ENVPILOT_WORKTREE_END";

/** The line for a hook file we must not edit ourselves. */
export const WORKTREE_HOOK_LINE = 'envpilot hook post-checkout "$@" || true';

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * Apps opened from the Dock hand git a PATH with neither node nor envpilot, so
 * the block carries both full paths. PATH is the fallback, for when an upgrade
 * has moved them.
 */
function worktreeBlock(node: string, cli: string): string {
  return `${WORKTREE_START_MARKER} - Do not remove. Installed by Envpilot CLI.
# Downloads secrets into a new git worktree. Never blocks the checkout.
if [ "$3" = "1" ]; then
  case "$1" in
    *[!0]*) ;;
    *)
      if [ -x ${shellQuote(node)} ] && [ -f ${shellQuote(cli)} ]; then
        ${shellQuote(node)} ${shellQuote(cli)} hook post-checkout "$@" || true
      elif command -v envpilot >/dev/null 2>&1; then
        ${WORKTREE_HOOK_LINE}
      fi
      ;;
  esac
fi
${WORKTREE_END_MARKER}`;
}

export type WorktreeHookState =
  | { state: "installed" | "missing"; hookPath: string }
  /** The hooks folder is committed or shared with other repos: not ours. */
  | { state: "manual"; hookPath: string }
  | { state: "no-repo" };

/** Whether new worktrees of this repo get their secrets. */
export function worktreeHookState(directory?: string): WorktreeHookState {
  const root = findGitRoot(directory);
  if (!root) return { state: "no-repo" };
  const hooksDir = getHooksDir(root);
  const hookPath = join(hooksDir, "post-checkout");
  let content = "";
  try {
    content = readFileSync(hookPath, "utf-8");
  } catch {
    // Not there yet
  }
  if (
    content.includes(WORKTREE_START_MARKER) ||
    content.includes("envpilot hook post-checkout")
  ) {
    return { state: "installed", hookPath };
  }
  const ours = !relative(resolveGitDir(root), hooksDir).startsWith("..");
  const isShell = !content.startsWith("#!") || /^#!.*sh\b/.test(content);
  return { state: ours && isShell ? "missing" : "manual", hookPath };
}

/** Install or refresh the worktree hook, unless the hooks folder is not ours. */
export function installWorktreeHook(directory?: string): WorktreeHookState {
  const current = worktreeHookState(directory);
  if (current.state === "no-repo" || current.state === "manual") return current;
  const cli = process.argv[1];
  if (!cli) return current;
  upsertHookBlock(current.hookPath, {
    start: WORKTREE_START_MARKER,
    end: WORKTREE_END_MARKER,
    block: worktreeBlock(process.execPath, realpathSync(cli)),
  });
  return { state: "installed", hookPath: current.hookPath };
}
