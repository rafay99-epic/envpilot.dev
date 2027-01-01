import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectNamedLike } from "../../src/commands/init.js";
import { sandbox, TEST_BINARY, type Sandbox } from "./harness.js";

const PRINT_TOKEN = ["run", "--", "sh", "-c", 'echo "[$TOKEN]"'];
const ENTER = "\r";

function withVariables(cli: Sandbox): void {
  const variables = (projectId: unknown) => [
    {
      _id: "var_1",
      key: "TOKEN",
      value: `value-of-${projectId}`,
      environments: ["development"],
    },
  ];
  cli.answers["features/variables/values:pullValues"] = ({ projectId }) => ({
    variables: variables(projectId),
    meta: {},
  });
  cli.answers["features/variables/queries:listWithAccess"] = ({ projectId }) =>
    variables(projectId).map((variable) => ({ ...variable, hasAccess: true }));
}

// Needs a Node preload to reach the fake WorkOS, which a binary cannot load.
describe.skipIf(TEST_BINARY)("a person at a terminal", () => {
  it("signs in, connects the folder and gets the command run, once", async () => {
    await using cli = await sandbox();
    withVariables(cli);
    await cli.run(["logout"]);

    const first = await cli.run(PRINT_TOKEN, {
      person: [
        ["Sign in now?", ENTER],
        ["Connect it now?", ENTER],
        ["Select an organization", ENTER],
        ["Select a project", ENTER],
        ["Select default environment", ENTER],
      ],
    });
    expect(first).toMatchObject({ code: 0, hung: false });
    expect(first.stdout).toContain("[value-of-prj_web]");

    const second = await cli.run(PRINT_TOKEN, { person: [] });
    expect(second).toMatchObject({ code: 0, hung: false });
    expect(second.stdout).toContain("[value-of-prj_web]");
    expect(second.stdout).not.toContain("?");
  });

  it("signs in again when the session ended and finishes the command", async () => {
    await using cli = await sandbox({
      active: { organization: "org_acme", project: "prj_api" },
    });
    withVariables(cli);
    cli.link();
    cli.expireToken();
    cli.endSession();

    const result = await cli.run(PRINT_TOKEN, {
      person: [["Sign in now?", ENTER]],
    });

    expect(result).toMatchObject({ code: 0, hung: false });
    expect(result.stdout).toContain("Your session has ended.");
    expect(result.stdout).toContain("[value-of-prj_web]");
    expect(cli.accounts().user_1).toMatchObject({ activeProjectId: "prj_api" });
    expect(cli.config()).not.toHaveProperty("endedSession");
  });

  it("signs in again when saved secrets are too old to use", async () => {
    await using cli = await sandbox();
    withVariables(cli);
    cli.link();
    const run = ["run", "--cache-ttl", "600", ...PRINT_TOKEN.slice(1)];
    cli.expireToken();
    cli.endSession();

    const old = await cli.run(run, { person: [["Sign in now?", ENTER]] });
    expect(old).toMatchObject({ code: 0, hung: false });
    expect(old.stdout).toContain("[value-of-prj_web]");

    cli.expireToken();
    cli.endSession();
    const fresh = await cli.run(run, { person: [] });
    expect(fresh).toMatchObject({ code: 0, hung: false });
    expect(fresh.stdout).toContain("[value-of-prj_web]");
  });

  it.each([
    ["list", "linked"],
    ["switch", "staging"],
    ["switch", "web"],
  ])(
    "does `%s %s` without WorkOS, because it is all in this folder",
    async (...args) => {
      await using cli = await sandbox();
      cli.link();
      cli.expireToken();

      expect(await cli.run(args, { person: [] })).toMatchObject({ code: 0 });
      expect(cli.workos.refreshes).toBe(0);
    }
  );

  it("connects a new folder for `pull --all` too", async () => {
    await using cli = await sandbox();
    withVariables(cli);

    const result = await cli.run(["pull", "--all", "--force"], {
      person: [
        ["Connect it now?", ENTER],
        ["Select an organization", ENTER],
        ["Select a project", ENTER],
        ["Select default environment", ENTER],
      ],
    });

    expect(result).toMatchObject({ code: 0, hung: false });
    expect(result.stdout).toContain("Pulled 1 project");
  });

  it("does not ask a busy WorkOS all over again", async () => {
    await using cli = await sandbox();
    cli.expireToken();
    cli.workos.busy = true;

    const result = await cli.run(["list", "orgs"], { person: [] });

    expect(result).toMatchObject({ code: 1, hung: false });
    expect(cli.workos.refreshes).toBe(3);
  });

  it("leaves nothing about you behind when you log out of an ended session", async () => {
    await using cli = await sandbox();
    cli.expireToken();
    cli.endSession();
    await cli.run(["list", "orgs"]);
    expect(JSON.stringify(cli.config())).toContain("sam@example.com");

    await cli.run(["logout"]);
    expect(JSON.stringify(cli.config())).not.toContain("sam@example.com");
  });

  it("changes nothing when the answer is no", async () => {
    await using cli = await sandbox();
    const noLink = await cli.run(PRINT_TOKEN, {
      person: [["Connect it now?", `n${ENTER}`]],
    });
    expect(noLink.code).toBe(1);
    expect(existsSync(join(cli.dir, ".envpilot"))).toBe(false);

    await cli.run(["logout"]);
    const noLogin = await cli.run(PRINT_TOKEN, {
      person: [["Sign in now?", `n${ENTER}`]],
    });
    expect(noLogin.code).toBe(2);
  });

  it("still answers from saved secrets when WorkOS is unreachable", async () => {
    await using cli = await sandbox();
    withVariables(cli);
    cli.link();
    await cli.run(PRINT_TOKEN);
    cli.expireToken();
    cli.workos.down = true;

    const result = await cli.run(PRINT_TOKEN, { person: [] });

    expect(result).toMatchObject({ code: 0, hung: false });
    expect(result.stdout).toContain("[value-of-prj_web]");
  });
});

describe("a script", () => {
  it("is never asked, and is told what to run", async () => {
    await using cli = await sandbox();
    const unlinked = await cli.run(PRINT_TOKEN, { stdin: "open" });
    expect(unlinked).toMatchObject({ code: 1, hung: false });
    expect(unlinked.stderr).toContain("envpilot init");

    await cli.run(["logout"]);
    const signedOut = await cli.run(PRINT_TOKEN, { stdin: "open" });
    expect(signedOut).toMatchObject({ code: 2, hung: false });
    expect(signedOut.stderr).toContain("envpilot login");
  });
});

describe("the project offered first", () => {
  const projects = [
    { name: "Web", slug: "web" },
    { name: "Luma Cash", slug: "luma-cash-2" },
  ];

  it("is nobody's guess when two are named alike", () => {
    const alike = [...projects, { name: "luma-cash", slug: "lc" }];
    expect(projectNamedLike(alike, "luma-cash")).toBeUndefined();
  });

  it.each([
    ["luma_cash", "luma-cash-2"],
    ["Luma-Cash-2", "luma-cash-2"],
    ["web", "web"],
    ["website", undefined],
  ])("for a folder called %s is %s", (folder, slug) => {
    expect(projectNamedLike(projects, folder)?.slug).toBe(slug);
  });
});
