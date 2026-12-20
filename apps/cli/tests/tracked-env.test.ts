import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrackedEnvFiles } from "../src/lib/project-config.js";

describe("getTrackedEnvFiles", () => {
  let repo: string;

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  function trackedRepo(files: string[]): string {
    repo = mkdtempSync(join(tmpdir(), "envpilot-tracked-"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    for (const file of files) writeFileSync(join(repo, file), "KEY=value\n");
    execFileSync("git", ["add", ...files], { cwd: repo });
    return repo;
  }

  it("ignores committed templates, which pull and push used to refuse", () => {
    const dir = trackedRepo([".env.example", ".env.sample", ".env.template"]);

    expect(getTrackedEnvFiles(dir)).toEqual([]);
  });

  it("ignores a template whatever its case", () => {
    const dir = trackedRepo([".env.Example"]);

    expect(getTrackedEnvFiles(dir)).toEqual([]);
  });

  it("still reports a real env file", () => {
    const dir = trackedRepo([".env", ".env.local", ".env.example"]);

    expect(getTrackedEnvFiles(dir).sort()).toEqual([".env", ".env.local"]);
  });
});
