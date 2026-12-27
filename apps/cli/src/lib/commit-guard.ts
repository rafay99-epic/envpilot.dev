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
    } catch {}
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

export function findGitRoot(startDir?: string): string | null {
  let dir = startDir || process.cwd();

  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = resolve(dir, "..");
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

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
  } catch {}

  const gitDir = resolveGitDir(repoRoot);
  return join(gitDir, "hooks");
}

/** Our block goes first: a hook that ends in `exit 0` would never reach it. */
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

function readHook(hookPath: string): string {
  try {
    return readFileSync(hookPath, "utf-8");
  } catch {
    return "";
  }
}

function isShellHook(content: string): boolean {
  return (
    !content.startsWith("#!") ||
    /^#!.*[/\s](?:ba|da|z|k|a)?sh(?:\s|$)/.test(content)
  );
}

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

const WORKTREE_START_MARKER = "# ENVPILOT_WORKTREE_START";
const WORKTREE_END_MARKER = "# ENVPILOT_WORKTREE_END";

export const WORKTREE_HOOK_LINE = 'envpilot hook post-checkout "$@" || true';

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

function pathsAreGone(content: string): boolean {
  const check = content.split("\n").find((line) => /if \[ -x '/.test(line));
  return [...(check ?? "").matchAll(/\[ -[xf] '(.+?)' \]/g)].some(
    ([, path]) => !existsSync(path.replaceAll("'\\''", "'"))
  );
}

export type WorktreeHookState =
  | { state: "installed"; hookPath: string; ours: boolean }
  | { state: "missing"; hookPath: string }
  | { state: "manual"; hookPath: string; isShell: boolean }
  | { state: "no-repo" };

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
