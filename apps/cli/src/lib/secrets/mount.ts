import { lstatSync, rmSync, type Stats } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { serveSecretsPipe, toDotenv, type SecretsPipe } from "./pipe.js";

export interface MountOptions {
  maxReads?: number;
}

export function mountSecrets(
  values: Map<string, string>,
  mountPath: string,
  options?: MountOptions
): SecretsPipe {
  const target = resolve(process.cwd(), mountPath);
  const existing = lstatSync(target, { throwIfNoEntry: false });

  if (existing) {
    if (!existing.isFIFO()) {
      throw new Error(
        `Refusing to mount over ${target}: a ${describe(existing)} already exists there. Choose a path that does not exist, or remove it first.`
      );
    }
    rmSync(target, { force: true });
  }

  return serveSecretsPipe({
    dir: dirname(target),
    filename: basename(target),
    payload: toDotenv(values),
    maxReads: options?.maxReads,
  });
}

function describe(stats: Stats): string {
  if (stats.isDirectory()) return "directory";
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isSocket()) return "socket";
  return "file";
}
