import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDigest } from "@envpilot/secret-files";
import { expect, it } from "vitest";
import { sandbox } from "./harness.js";

const parse = (stdout: string): unknown => JSON.parse(stdout);

it.concurrent.each([
  [["list", "orgs"]],
  [["list", "projects"]],
  [["list", "variables"]],
  [["list", "linked"]],
  [["requests"]],
  [["requests", "--changes"]],
  [["files", "list"]],
  [["files", "status"]],
])("`%j` prints [] when there is nothing", async (args) => {
  await using cli = await sandbox();
  if (args[1] !== "linked") cli.link();
  for (const path of [
    "features/organizations/queries:listForUser",
    "features/projects/queries:listWithStats",
    "features/variables/requests/queries:listForProject",
    "features/changeRequests/queries:listForProject",
    "features/files/queries:list",
  ]) {
    cli.answers[path] = () => [];
  }
  cli.answers["features/variables/values:pullValues"] = () => ({
    variables: [],
    meta: {},
  });

  const { code, stdout } = await cli.run([...args, "--json"]);

  expect(code).toBe(0);
  expect(parse(stdout)).toEqual([]);
});

it.concurrent.each([
  [["whoami"], { user: { email: "sam@example.com" } }],
  [["accounts"], [{ email: "sam@example.com", active: true }]],
  [["accounts", "list"], [{ email: "sam@example.com", active: true }]],
  [["config", "list"], { authenticated: true, linkProblem: null }],
  [["list", "linked"], [{ projectId: "prj_web", active: true }]],
  [
    ["list", "orgs"],
    [{ slug: "acme" }, { slug: "beta" }],
  ],
])("`%j` prints data and never a token", async (args, expected) => {
  await using cli = await sandbox();
  cli.link();

  const { code, stdout } = await cli.run([...args, "--json"]);

  expect(code).toBe(0);
  expect(parse(stdout)).toMatchObject(expected);
  expect(stdout).not.toMatch(/refresh-0|eyJ/);
});

it.concurrent.each([
  [["list", "projects"], 6, "NEEDS_INPUT"],
  [["usage"], 6, "NEEDS_INPUT"],
  [["list", "nonsense"], 1, "INVALID_INPUT"],
  [["requests"], 1, "NOT_INITIALIZED"],
  [["files", "list"], 1, "NOT_INITIALIZED"],
])("`%j` fails as JSON with exit code %i", async (args, exit, error) => {
  await using cli = await sandbox();

  const { code, stdout } = await cli.run([...args, "--json"]);

  expect(code).toBe(exit);
  expect(parse(stdout)).toMatchObject({ error: { code: error } });
});

it("lists secret files with their state and without the digest salt", async () => {
  await using cli = await sandbox();
  cli.link();
  const salt = Buffer.from("salt").toString("base64");
  const file = (path: string, mode: number) => {
    writeFileSync(join(cli.dir, path), path);
    chmodSync(join(cli.dir, path), mode);
    return {
      _id: path,
      name: path,
      path,
      mode: "0600",
      size: 1,
      sha256: localDigest(Buffer.from(path), salt),
      digestSalt: salt,
      environments: ["development"],
    };
  };
  const files = [file("good.key", 0o600), file("open.key", 0o644)];
  cli.answers["features/files/queries:list"] = () => files;

  const list = await cli.run(["files", "list", "--json"]);
  const status = await cli.run(["files", "status", "--json"]);

  expect(parse(list.stdout)).toMatchObject([
    { path: "good.key", mode: "0600" },
    { path: "open.key", mode: "0600" },
  ]);
  expect(parse(status.stdout)).toMatchObject([
    { path: "good.key", status: "in-sync" },
    { path: "open.key", status: "wrong-mode" },
  ]);
  expect(list.stdout + status.stdout).not.toContain("digestSalt");
});

it("fails as JSON before a command starts, too", async () => {
  await using cli = await sandbox();
  await using old = await sandbox({
    versions: { cli: "99.0.0", minCli: "99.0.0" },
  });

  const typo = await cli.run(["whoami", "--json", "--bogus"]);
  expect(typo.code).toBe(1);
  expect(parse(typo.stdout)).toEqual({
    error: { code: "INVALID_INPUT", message: "unknown option '--bogus'" },
  });

  const blocked = await old.run(["whoami", "--json"]);
  expect(blocked.code).toBe(1);
  expect(parse(blocked.stdout)).toMatchObject({
    error: { code: "UPGRADE_REQUIRED" },
  });
});
