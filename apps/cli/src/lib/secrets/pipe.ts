import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  createWriteStream,
  mkdtempSync,
  openSync,
  rmSync,
  type WriteStream,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringifyEnv } from "../env-file.js";

export interface SecretsPipe {
  path: string;
  close(): void;
}

export interface ServePipeOptions {
  dir: string;
  filename: string;
  payload: string;
  maxReads?: number;
}

export function toDotenv(values: Map<string, string>): string {
  return stringifyEnv(Object.fromEntries(values));
}

export function isPipeSupported(): boolean {
  if (process.platform === "win32") return false;
  if (mkfifoAvailable === undefined) {
    try {
      execFileSync("/bin/sh", ["-c", "command -v mkfifo"], { stdio: "ignore" });
      mkfifoAvailable = true;
    } catch {
      mkfifoAvailable = false;
    }
  }
  return mkfifoAvailable;
}

export function createSecretsDir(): string {
  return mkdtempSync(join(tmpdir(), "envpilot-"));
}

export function serveSecretsPipe(options: ServePipeOptions): SecretsPipe {
  const { dir, filename, payload, maxReads } = options;
  const path = join(dir, filename);

  execFileSync("mkfifo", ["-m", "600", path]);

  let closed = false;
  let reads = 0;
  let current: WriteStream | null = null;
  let opening = false;

  const unlink = (): void => {
    try {
      rmSync(path, { force: true });
    } catch {}
  };

  const serve = (): void => {
    if (closed) return;
    if (maxReads !== undefined && reads >= maxReads) {
      unlink();
      return;
    }

    // openSync would block the event loop until a reader arrives.
    const stream = createWriteStream(path, { flags: "w" });
    current = stream;
    opening = true;
    stream.on("open", () => (opening = false));

    let retry = true;
    stream.on("error", (err: NodeJS.ErrnoException) => {
      retry = err.code === "EPIPE";
    });
    stream.on("close", () => {
      if (current === stream) current = null;
      if (closed || !retry) {
        unlink();
        return;
      }
      reads += 1;
      serve();
    });

    stream.end(payload);
  };

  serve();

  return {
    path,
    close(): void {
      if (closed) return;
      closed = true;
      const writer = current;
      current = null;

      // An open waiting for a reader cannot be cancelled and keeps the process
      // alive, so it gets one until it is through. Only then: a reader held
      // during a write would hide that the real one has left.
      let reader: number | undefined;
      if (opening) {
        try {
          reader = openSync(
            path,
            fsConstants.O_RDONLY | fsConstants.O_NONBLOCK
          );
        } catch {}
      }
      writer
        ?.once("close", () => {
          if (reader !== undefined) closeSync(reader);
        })
        .destroy();
      unlink();
    },
  };
}

let mkfifoAvailable: boolean | undefined;
