import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withRefreshLock } from "../src/lib/config-lock.js";

const { lock } = vi.hoisted(() => ({ lock: vi.fn() }));
vi.mock("proper-lockfile", async (original) => {
  const real = await original<typeof import("proper-lockfile")>();
  lock.mockImplementation(real.lock);
  return { ...real, lock };
});

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "envpilot-refresh-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const offline = Object.assign(new Error("no network"), {
  code: "SESSION_REFRESH_OFFLINE",
});

it("shares one failed attempt with everyone who waited for it", async () => {
  const refresh = vi.fn(async () => {
    await new Promise((done) => setTimeout(done, 200));
    throw offline;
  });
  const attempt = () => withRefreshLock(join(dir, "config.json"), refresh);

  const results = await Promise.allSettled([1, 2, 3, 4, 5].map(attempt));
  for (const result of results) {
    expect(result).toMatchObject({
      reason: { code: "SESSION_REFRESH_OFFLINE" },
    });
  }
  expect(refresh).toHaveBeenCalledTimes(1);

  await expect(attempt()).rejects.toThrow();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("counts a lock it never gets as offline, which keeps saved secrets", async () => {
  lock.mockRejectedValueOnce(
    Object.assign(new Error("locked"), { code: "ELOCKED" })
  );

  await expect(
    withRefreshLock(join(dir, "config.json"), async () => "token")
  ).rejects.toMatchObject({ code: "SESSION_REFRESH_OFFLINE" });
});
