import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createSecretsDir, serveSecretsPipe } from "../src/lib/secrets/pipe.js";

const pendingOpens = () =>
  process.getActiveResourcesInfo().filter((name) => name === "FSReqCallback");

it.skipIf(process.platform === "win32")(
  "closing a pipe never leaves an open behind that keeps the CLI running",
  async () => {
    const dirs: string[] = [];
    for (let i = 0; i < 40; i++) {
      const dir = createSecretsDir();
      dirs.push(dir);
      const pipe = serveSecretsPipe({ dir, filename: "p", payload: "A=1\n" });
      // Land before, during and after the writer's own open.
      if (i % 3 === 1) await new Promise((done) => setImmediate(done));
      if (i % 3 === 2) await new Promise((done) => setTimeout(done, i % 5));
      pipe.close();
    }

    await vi.waitFor(() => expect(pendingOpens()).toEqual([]), 5000);
    expect(dirs.flatMap((dir) => readdirSync(dir))).toEqual([]);
    for (const dir of dirs) rmSync(dir, { recursive: true });
  }
);

it.skipIf(process.platform === "win32")(
  "closing a pipe mid-write ends once a reader that never read is gone",
  async () => {
    const dir = createSecretsDir();
    const payload = "x".repeat(1_000_000);
    const pipe = serveSecretsPipe({ dir, filename: "p", payload });
    const reader = spawn("sh", [
      "-c",
      'exec 3<"$0"; echo open; sleep 1',
      pipe.path,
    ]);
    await once(reader.stdout, "data");
    await new Promise((done) => setTimeout(done, 200));

    pipe.close();

    await vi.waitFor(() => expect(pendingOpens()).toEqual([]), 5000);
    rmSync(dir, { recursive: true });
  }
);
