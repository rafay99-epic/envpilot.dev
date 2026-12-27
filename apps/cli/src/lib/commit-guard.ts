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
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { execSync } from "node:child_process";
import { selfCommand } from "./self.js";
import { shellQuote } from "./shell.js";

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
 * The git dir that holds a repo's hooks. A worktree's `.git` is a file naming
 * its own git dir, whose `commondir` file names the shared one. A submodule's
 * is a file too, but it has no `commondir`: its git dir is its own.
 */
function resolveGitDir(repoRoot: string): string {
  const gitPath = join(repoRoot, ".git");
  try {
    if (statSync(gitPath).isDirectory()) return gitPath;
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitPath, "utf-8"));
    if (!pointer) return gitPath;
    const gitDir = resolve(repoRoot, pointer[1].trim());
    const commonDir = join(gitDir, "commondir");
    return existsSync(commonDir)
      ? resolve(gitDir, readFileSync(commonDir, "utf-8").trim())
      : gitDir;
  } catch {
    return gitPath;
  }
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
 * Put our marked block in a hook file, keeping whatever else is there. It goes
 * first: a hook that ends in `exit 0` or `exec` would never reach it. Running
 * it again replaces the block instead of adding a second one.
 */
function upsertHookBlock(
  hookPath: string,
  { start, end, block }: { start: string; end: string; block: string }
): "installed" | "updated" {
  mkdirSync(dirname(hookPath), { recursive: true });
  const existing = readHook(hookPath);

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

  const [, shebang = "#!/bin/sh", rest] =
    /^(#!.*)?\r?\n?([\s\S]*)$/.exec(existing) ?? [];
  const body = rest?.trim() ? `\n${rest.trim()}\n` : "";
  atomicWriteFileSync(hookPath, `${shebang}\n\n${block}\n${body}`, 0o755);
  return "installed";
}

/** A hook file's content, empty when there is none. */
function readHook(hookPath: string): string {
  try {
    return readFileSync(hookPath, "utf-8");
  } catch {
    return "";
  }
}

/**
 * Whether our blocks run in this hook. They are POSIX shell: a Python hook, or
 * a fish or csh one, would break on them.
 */
function isShellHook(content: string): boolean {
  return (
    !content.startsWith("#!") ||
    /^#!.*[/\s](?:ba|da|z|k|a)?sh(?:\s|$)/.test(content)
  );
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
    if (!isShellHook(readHook(hookPath))) {
      return {
        installed: false,
        hookPath: null,
        message: `${hookPath} is not a shell script, so the commit guard was not added.`,
      };
    }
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

/**
 * Apps opened from the Dock hand git a PATH with neither node nor envpilot, so
 * the block carries the full paths. PATH is the fallback, for when an upgrade
 * has moved them.
 */
function worktreeBlock(command: readonly string[]): string {
  const paths = command.map(shellQuote);
  const present = paths
    .map((path, index) => `[ ${index === 0 ? "-x" : "-f"} ${path} ]`)
    .join(" && ");
  return `${WORKTREE_START_MARKER} - Do not remove. Installed by Envpilot CLI.
# Downloads secrets into a new git worktree. Never blocks the checkout.
if [ "$3" = "1" ]; then
  case "$1" in
    *[!0]*) ;;
    *)
      if ${present}; then
        ${paths.join(" ")} hook post-checkout "$@" || true
      elif command -v envpilot >/dev/null 2>&1; then
        ${WORKTREE_HOOK_LINE}
      fi
      ;;
  esac
fi
${WORKTREE_END_MARKER}`;
}

/** Whether an upgrade moved a file the block calls. */
function pathsAreGone(content: string): boolean {
  const check = content.split("\n").find((line) => /if \[ -x '/.test(line));
  return [...(check ?? "").matchAll(/\[ -[xf] '(.+?)' \]/g)].some(
    ([, path]) => !existsSync(path.replaceAll("'\\''", "'"))
  );
}

export type WorktreeHookState =
  /** `ours` is false when a person added the line, or we may not edit it. */
  | { state: "installed"; hookPath: string; ours: boolean }
  /** Not there, or it calls a node or CLI that has moved. */
  | { state: "missing"; hookPath: string }
  /** Not ours to edit: a shared or committed folder, or not a shell script. */
  | { state: "manual"; hookPath: string; isShell: boolean }
  | { state: "no-repo" };

/** The path with symlinks followed, as far as it exists. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return join(realPath(dirname(path)), basename(path));
  }
}

function isInside(parent: string, child: string): boolean {
  const path = relative(realPath(parent), realPath(child));
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

/** Whether new worktrees of this repo get their secrets. */
export function worktreeHookState(directory?: string): WorktreeHookState {
  const root = findGitRoot(directory);
  if (!root) return { state: "no-repo" };
  const hookPath = join(getHooksDir(root), "post-checkout");
  const content = readHook(hookPath);
  const isShell = isShellHook(content);
  const ours = isShell && isInside(resolveGitDir(root), hookPath);
  if (content.includes(WORKTREE_START_MARKER)) {
    return ours && pathsAreGone(content)
      ? { state: "missing", hookPath }
      : { state: "installed", hookPath, ours };
  }
  if (/^(?!\s*#).*envpilot hook post-checkout/m.test(content)) {
    return { state: "installed", hookPath, ours: false };
  }
  return ours
    ? { state: "missing", hookPath }
    : { state: "manual", hookPath, isShell };
}

/** Install or refresh the worktree hook, unless the hooks folder is not ours. */
export function installWorktreeHook(directory?: string): WorktreeHookState {
  const current = worktreeHookState(directory);
  if (current.state === "no-repo" || current.state === "manual") return current;
  if (current.state === "installed" && !current.ours) return current;
  const command = selfCommand();
  if (command.length === 0) return current;
  upsertHookBlock(current.hookPath, {
    start: WORKTREE_START_MARKER,
    end: WORKTREE_END_MARKER,
    block: worktreeBlock(command),
  });
  return { state: "installed", hookPath: current.hookPath, ours: true };
}
