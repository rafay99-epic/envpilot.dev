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

export function findRepoRoot(directory: string): string | null {
  let current = resolve(directory);
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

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
      } catch {}
    }
  }
  return created;
}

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
