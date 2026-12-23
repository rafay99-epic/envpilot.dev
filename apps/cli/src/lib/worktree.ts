import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

/** The nearest directory at or above `directory` that holds a `.git`. */
export function findRepoRoot(directory: string): string | null {
  let current = resolve(directory);
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * The main checkout a linked worktree belongs to, or null when `worktreeRoot`
 * is not one. Read from git's own files, so it needs no git process: a
 * worktree's `.git` is a file naming its git dir, whose `commondir` file names
 * the shared one. A submodule has no `commondir`, and a bare repository has no
 * checkout, so both give null.
 */
export function mainCheckoutOf(worktreeRoot: string): string | null {
  const dotGit = join(worktreeRoot, ".git");
  try {
    if (!statSync(dotGit).isFile()) return null;
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf-8"));
    if (!pointer) return null;
    const gitDir = resolve(worktreeRoot, pointer[1].trim());
    const commonDir = resolve(
      gitDir,
      readFileSync(join(gitDir, "commondir"), "utf-8").trim()
    );
    return basename(commonDir) === ".git" ? dirname(commonDir) : null;
  } catch {
    return null;
  }
}

/** Directories holding tracked files: where a link or an env file can matter. */
export function trackedDirectories(root: string): string[] {
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const directories = new Set<string>();
  for (const file of files.split("\0").filter(Boolean)) {
    let directory = dirname(file);
    while (!directories.has(directory)) {
      directories.add(directory);
      directory = dirname(directory);
    }
  }
  return [...directories];
}

/**
 * Recreate the env symlinks a monorepo keeps in its main checkout, such as
 * `apps/web/.env.local` pointing at the root file. Git ignores them, so a new
 * worktree has none. Only links to one of `fileNames` at the root are copied,
 * and none into the folders in `except`.
 */
export function copyEnvLinks(
  mainRoot: string,
  worktreeRoot: string,
  fileNames: readonly string[],
  except: readonly string[] = []
): string[] {
  const created: string[] = [];
  const mainReal = realpathSync(mainRoot);
  for (const directory of trackedDirectories(worktreeRoot)) {
    if (directory === "." || except.includes(directory)) continue;
    for (const name of fileNames) {
      const source = join(mainRoot, directory, name);
      const target = join(worktreeRoot, directory, name);
      try {
        if (!lstatSync(source).isSymbolicLink()) continue;
        const link = readlinkSync(source);
        const pointsAt = isAbsolute(link)
          ? link
          : resolve(dirname(source), link);
        const fromRoot = relative(
          mainReal,
          join(realpathSync(dirname(pointsAt)), basename(pointsAt))
        );
        if (!fileNames.includes(fromRoot)) continue;
        if (!isIgnored(target, worktreeRoot)) continue;
        symlinkSync(
          relative(dirname(target), join(worktreeRoot, fromRoot)),
          target
        );
        created.push(join(directory, name));
      } catch {
        // No such link in the main checkout, or one is already here.
      }
    }
  }
  return created;
}

/** Whether git ignores this path, whether or not it exists yet. */
export function isIgnored(path: string, root: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}
