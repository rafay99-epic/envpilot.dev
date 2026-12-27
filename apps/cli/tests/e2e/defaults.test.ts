import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { PROJECTS, sandbox } from "./harness.js";

const active = { organization: "org_acme", project: "prj_api" };

it("uses the active organization and project when none is named", async () => {
  await using cli = await sandbox({ active });
  let asked: unknown;
  cli.answers["features/variables/values:pullValues"] = (args) => {
    asked = args.projectId;
    return { variables: [], meta: {} };
  };

  expect((await cli.run(["list", "projects"])).stdout).toContain("Web");
  expect(await cli.run(["list", "variables"])).toMatchObject({ code: 0 });
  expect(asked).toBe("prj_api");

  const { stdout } = await cli.run(["whoami"]);
  expect(stdout).toContain("Acme (org_acme)");
  expect(stdout).toContain("Api (prj_api)");
});

it("finds an organization and project by slug, and lists yours on a typo", async () => {
  await using cli = await sandbox();
  cli.answers["features/variables/values:pullValues"] = () => ({
    variables: [],
    meta: {},
  });
  const variables = (...flags: string[]) =>
    cli.run(["list", "variables", ...flags]);

  expect(await variables("-o", "acme", "-p", "web")).toMatchObject({ code: 0 });
  expect((await variables("-o", "acme", "-p", "wbe")).stderr).toContain(
    "Project not found: wbe\nSuggestion: Available: web, api."
  );
  expect((await cli.run(["list", "projects", "-o", "acmee"])).stderr).toContain(
    "Organization not found: acmee\nSuggestion: Yours: acme, beta."
  );
});

it("replaces a bare server error with the request to quote", async () => {
  await using cli = await sandbox({ active });
  cli.answers["features/projects/queries:listWithStats"] = () => {
    throw new Error("[Request ID: abc123] Server Error");
  };

  const { code, stderr } = await cli.run(["list", "projects"]);

  expect(code).toBe(1);
  expect(stderr).toContain(
    "Something went wrong on the server (request abc123)."
  );
});

it.each([
  [["environment", "staging"], "Switched to staging environment"],
  [["env", "prod"], "Switched to production environment"],
  [["project", "api"], "Switched to project: Api"],
  [["org", "beta"], "Switched to organization: Beta"],
])("understands `switch %j`", async (args, says) => {
  await using cli = await sandbox();
  cli.link();

  expect((await cli.run(["switch", ...args])).stdout).toContain(says);
});

it("finishes when a server starts an answer and never ends it", async () => {
  await using cli = await sandbox({ active });

  cli.stalls.version = true;
  expect(await cli.run(["config", "path"])).toMatchObject({
    code: 0,
    hung: false,
  });

  cli.stalls.convex = true;
  const { code, hung, stderr } = await cli.run(["list", "projects"], {
    env: { ENVPILOT_TIMEOUT_MS: "500" },
  });
  expect({ code, hung }).toEqual({ code: 1, hung: false });
  expect(stderr).toContain("Envpilot did not answer in time.");
});

it("reads the project of the organization it was given, not a linked namesake", async () => {
  await using cli = await sandbox();
  cli.link();
  const asked: unknown[] = [];
  cli.answers["features/projects/queries:listWithStats"] = (args) =>
    args.organizationId === "org_beta"
      ? [{ ...PROJECTS[0], _id: "prj_beta_web", organizationId: "org_beta" }]
      : PROJECTS;
  cli.answers["features/variables/values:pullValues"] = (args) => {
    asked.push(args.projectId);
    return { variables: [], meta: {} };
  };

  await cli.run(["list", "variables", "-o", "beta", "-p", "Web"]);
  await cli.run(["list", "variables", "-p", "Web"]);
  await cli.run(["list", "variables", "-p", "prj_api"]);

  expect(asked).toEqual(["prj_beta_web", "prj_web", "prj_api"]);
});

it("never answers with a project of another organization than the one named", async () => {
  for (const linked of [false, true]) {
    await using cli = await sandbox({ active });
    if (linked) cli.link();
    let reads = 0;
    cli.answers["features/variables/values:pullValues"] = () => {
      reads++;
      return { variables: [], meta: {} };
    };

    const { code, stderr } = await cli.run(["list", "variables", "-o", "beta"]);
    expect({ code, reads }).toEqual({ code: 1, reads: 0 });
    expect(stderr).toContain("is not in beta. Name one that is with --project");

    expect(await cli.run(["list", "variables", "-o", "acme"])).toMatchObject({
      code: 0,
    });
    expect(reads).toBe(1);
  }
});

it("still reads shared variables for someone who cannot see the project", async () => {
  await using cli = await sandbox();
  cli.link();
  cli.answers["features/projects/queries:getById"] = () => null;
  cli.answers["features/variables/values:pullValues"] = () => ({
    variables: [],
    meta: {},
  });
  const list = (organization: string) =>
    cli.run(["list", "variables", "-o", organization]);

  expect(await list("acme")).toMatchObject({ code: 0 });
  expect(await list("beta")).toMatchObject({ code: 1 });
});

it("trusts the server over a link that names the wrong organization", async () => {
  await using cli = await sandbox();
  cli.link({ organizationId: "org_beta" });

  expect(await cli.run(["list", "variables", "-o", "beta"])).toMatchObject({
    code: 1,
  });
});

it("lists no projects for someone without an organization", async () => {
  await using cli = await sandbox();
  cli.answers["features/organizations/queries:listForUser"] = () => [];

  const { code, stdout } = await cli.run(["list", "projects", "--json"]);

  expect({ code, projects: JSON.parse(stdout) }).toEqual({
    code: 0,
    projects: [],
  });
  expect(await cli.run(["usage"])).toMatchObject({ code: 1 });
});

it("keeps the link pointing at one project after a switch", async () => {
  await using cli = await sandbox();
  cli.link();
  const link = () =>
    JSON.parse(readFileSync(join(cli.dir, ".envpilot"), "utf8")).projects;

  await cli.run(["switch", "org", "beta"]);
  expect(link()).toMatchObject([
    { projectId: "prj_web", organizationId: "org_acme" },
  ]);

  await cli.run(["switch", "project", "api"]);
  expect(link()).toMatchObject([
    { projectId: "prj_api", projectName: "Api", organizationName: "Acme" },
  ]);
});

it("still shows an active project it cannot load", async () => {
  await using cli = await sandbox({
    active: { organization: "org_gone", project: "prj_gone" },
  });

  const { stdout } = await cli.run(["whoami", "--json"]);

  expect(JSON.parse(stdout)).toMatchObject({
    organization: { id: "org_gone", name: null },
    project: { id: "prj_gone", name: null },
  });
});

it.each([
  ["an unknown environment", { environment: "prodution" }],
  ["a missing project", { projectId: undefined }],
])("never reads another project because the link has %s", async (_, damage) => {
  await using cli = await sandbox({ active });
  cli.link(damage);
  const pull = vi.fn(() => ({ variables: [], meta: {} }));
  cli.answers["features/variables/values:pullValues"] = pull;

  for (const args of [["list", "variables"], ["list", "projects"], ["usage"]]) {
    const { code, stderr } = await cli.run(args);
    expect(code).toBe(1);
    expect(stderr).toContain(".envpilot has a problem");
  }
  expect(pull).not.toHaveBeenCalled();
});
