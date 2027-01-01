import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ORGS, sandbox, TEST_BINARY } from "./harness.js";

const variable = {
  _id: "var_1",
  key: "TOKEN",
  value: "remote-value",
  environments: ["development"],
  projectId: "prj_web",
  isSensitive: false,
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  access: "write",
};

const pulled = {
  variables: [variable],
  meta: {
    role: "admin",
    projectRole: null,
    unifiedRole: "owner",
    assigned: true,
    grantOnly: false,
    environmentScope: null,
    hasWriteAccess: true,
    scopeRestricted: false,
  },
};

/** Every command that would ask a person something, and what it says instead. */
const NEEDS_AN_ANSWER: Array<{
  args: string[];
  linked?: boolean;
  tells: string;
}> = [
  { args: ["init"], tells: "Pass -o with one of: acme, beta." },
  { args: ["init", "-o", "acme"], tells: "Pass -p with one of: web, api." },
  {
    args: ["init", "-o", "acme", "-p", "web"],
    tells: "Pass -e with one of: development, staging, production.",
  },
  { args: ["init"], linked: true, tells: "Pass --force" },
  { args: ["switch"], linked: true, tells: "an environment or project" },
  { args: ["unlink"], linked: true, tells: "Pass --force" },
  { args: ["push"], linked: true, tells: "Pass --force to push" },
  { args: ["pull"], linked: true, tells: "Pass --force to overwrite it" },
  { args: ["request"], linked: true, tells: "envpilot secrets set" },
  { args: ["secrets", "set"], linked: true, tells: "KEY=VALUE" },
  { args: ["config", "reset"], tells: "Pass --yes" },
];

describe("without a terminal", () => {
  it.concurrent.each(
    NEEDS_AN_ANSWER.flatMap((row) =>
      (["closed", "open"] as const).map((stdin) => ({ ...row, stdin }))
    )
  )(
    "`$args` with stdin $stdin fails at once and names the flag",
    async ({ args, linked, tells, stdin }) => {
      await using cli = await sandbox();
      cli.answers["features/variables/values:pullValues"] = () => pulled;
      writeFileSync(join(cli.dir, ".env"), "TOKEN=local-value\n");
      writeFileSync(join(cli.dir, ".env.local"), "TOKEN=local-value\n");
      if (linked) cli.link();

      const result = await cli.run(args, { stdin });

      expect(result).toMatchObject({ code: 6, hung: false });
      expect(result.stderr).toContain(tells);
      expect(cli.accounts()).toHaveProperty("user_1");
    }
  );

  it("does the work when the flags answer every question", async () => {
    await using cli = await sandbox();
    const args = ["init", "-o", "acme", "-p", "web", "-e", "staging"];

    expect(await cli.run(args, { stdin: "open" })).toMatchObject({ code: 0 });
    expect(readFileSync(join(cli.dir, ".envpilot"), "utf8")).toContain(
      '"environment": "staging"'
    );
  });
});

// Needs a Node preload to fake the width, which a binary cannot load.
it.skipIf(TEST_BINARY).each(["0", "80"])(
  "finishes in a terminal %s columns wide",
  async (width) => {
    await using cli = await sandbox();
    const args = ["init", "-o", "acme", "-p", "web", "-e", "staging"];

    const result = await cli.run(args, { env: { FAKE_WIDTH: width } });

    expect(result).toMatchObject({ code: 0, hung: false });
  }
);

// Needs a Node preload to reach the fake WorkOS, which a binary cannot load.
describe.skipIf(TEST_BINARY)("several CLIs at once", () => {
  it("refresh the session once between them and stay signed in", async () => {
    await using cli = await sandbox({ tokenLeft: 0 });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => cli.run(["list", "orgs"]))
    );

    expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(cli.accounts().user_1.refreshToken).toBe("refresh-1");
  });

  it("all run from saved secrets when the session cannot be refreshed", async () => {
    await using cli = await sandbox();
    cli.link();
    cli.answers["features/variables/values:pullValues"] = () => pulled;
    cli.answers["features/variables/queries:listWithAccess"] = () => [
      { ...variable, hasAccess: true },
    ];
    const run = () => cli.run(["run", "--", "sh", "-c", 'echo "[$TOKEN]"']);
    await run();
    cli.expireToken();
    cli.workos.down = true;

    const results = await Promise.all(Array.from({ length: 6 }, run));

    for (const { code, stdout } of results) {
      expect(code).toBe(0);
      expect(stdout).toContain("[remote-value]");
    }
  });
});

describe("a command that did nothing", () => {
  it("`pull --all` stops when a file would be overwritten", async () => {
    await using cli = await sandbox();
    cli.link();
    cli.answers["features/variables/values:pullValues"] = () => pulled;
    writeFileSync(join(cli.dir, ".env.local"), "TOKEN=local-value\n");

    const { code, stderr } = await cli.run(["pull", "--all"]);

    expect(code).toBe(6);
    expect(stderr).toContain("Pass --force to overwrite it");
  });

  it("`pull --all` fails when a project could not be pulled", async () => {
    await using cli = await sandbox();
    cli.link();
    cli.answers["features/variables/values:pullValues"] = () => {
      throw new Error("no access");
    };

    expect(await cli.run(["pull", "--all", "--force"])).toMatchObject({
      code: 1,
    });
  });

  it.each(["", "# only a comment\n", "BAD-KEY=value\n"])(
    "`push` fails when the file holds %j",
    async (contents) => {
      await using cli = await sandbox();
      cli.link();
      writeFileSync(join(cli.dir, ".env.local"), contents);

      const { code, stderr } = await cli.run(["push", "--force"]);

      expect(code).toBe(1);
      expect(stderr).toContain("No valid variables found");
    }
  );
});

it("`switch` takes an organization and a project together", async () => {
  await using cli = await sandbox();

  const { code, stdout } = await cli.run(["switch", "-o", "acme", "-p", "api"]);

  expect(code).toBe(0);
  expect(stdout).toContain("Switched to project: Api");
  expect(readFileSync(join(cli.dir, ".envpilot"), "utf8")).toContain("prj_api");
});

it("a `switch` that fails changes nothing", async () => {
  await using cli = await sandbox();
  cli.answers["features/organizations/queries:listForUser"] = () =>
    ORGS.map((org) => ({ ...org, role: "member" }));

  const { code } = await cli.run(["switch", "-o", "beta", "-p", "missing"]);

  expect(code).toBe(1);
  expect(cli.accounts()).toMatchObject({ user_1: { role: "owner" } });
});
