import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sandbox } from "./harness.js";

it.concurrent.each([
  ["switch", "-e", "prodution"],
  ["init", "--force", "-o", "acme", "-p", "web", "-e", "prodution"],
  ["pull", "-e", "prodution"],
  ["push", "-e", "prodution"],
  ["list", "variables", "-e", "prodution"],
  ["secrets", "set", "KEY=value", "-e", "prodution"],
  ["files", "list", "-e", "prodution"],
  ["files", "pull", "-e", "prodution"],
  ["run", "-e", "prodution", "--", "true"],
  ["export", "-e", "prodution"],
])("`%s %s %s…` refuses a mistyped environment", async (...args) => {
  await using cli = await sandbox();
  cli.link();
  writeFileSync(join(cli.dir, ".env.local"), "KEY=value\n");
  const link = readFileSync(join(cli.dir, ".envpilot"), "utf8");

  const { code, stderr } = await cli.run(args);

  expect(code).toBe(1);
  expect(stderr).toContain(
    'Unknown environment "prodution". Use one of: development, staging, production.'
  );
  expect(readFileSync(join(cli.dir, ".envpilot"), "utf8")).toBe(link);
});

it("switches with a short name and saves the full one", async () => {
  await using cli = await sandbox();
  cli.link();

  expect(await cli.run(["switch", "-e", "prod"])).toMatchObject({ code: 0 });
  expect(readFileSync(join(cli.dir, ".envpilot"), "utf8")).toContain(
    '"environment": "production"'
  );
});

it("says what is wrong with a damaged link, and init --force repairs it", async () => {
  await using cli = await sandbox();
  cli.link({ environment: "prodution" });

  for (const args of [["pull"], ["run", "true"], ["unlink", "--force"]]) {
    const { code, stderr } = await cli.run(args);
    expect(code).toBe(1);
    expect(stderr).toContain(
      '.envpilot has a problem at "projects.0.environment"'
    );
  }
  expect((await cli.run(["doctor"])).stdout).toContain(
    '.envpilot has a problem at "projects.0.environment"'
  );
  expect(await cli.run(["list", "orgs"])).toMatchObject({ code: 0 });

  const fix = ["init", "--force", "-o", "acme", "-p", "web", "-e", "dev"];
  expect(await cli.run(fix)).toMatchObject({ code: 0 });
  expect((await cli.run(["list", "linked"])).stdout).toContain("development");
});

it("refuses a name every object has, such as __proto__", async () => {
  await using cli = await sandbox();
  cli.link();

  for (const name of ["__proto__", "constructor"]) {
    const { code, stderr } = await cli.run(["switch", "-e", name]);
    expect(code).toBe(1);
    expect(stderr).toContain(`Unknown environment "${name}"`);
  }
});

it("names the broken field in a link saved by an older CLI", async () => {
  await using cli = await sandbox();
  cli.link({ environment: "prodution" });
  const path = join(cli.dir, ".envpilot");
  const link = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...link, version: 2 }));

  expect((await cli.run(["pull"])).stderr).toContain(
    'problem at "projects.0.environment"'
  );
});

it("saves an environment once, however it was written", async () => {
  await using cli = await sandbox();
  cli.link();
  writeFileSync(join(cli.dir, "key.pem"), "key");
  let saved: unknown;
  cli.answers["features/files/values:uploadFile"] = (args) => {
    saved = args.environments;
    return { fileId: "file_1", size: 3, sha256: "sum" };
  };

  await cli.run(["files", "add", "key.pem", "-e", "dev,development,prod"]);

  expect(saved).toEqual(["development", "production"]);
});
