import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sandbox } from "./harness.js";

const pulled = {
  variables: [
    { _id: "v1", key: "TOKEN", value: "s3cret", environments: ["development"] },
  ],
  meta: {},
};

it("gives a command its secrets and passes its exit code on", async () => {
  await using cli = await sandbox();
  cli.link();
  cli.answers["features/variables/values:pullValues"] = () => pulled;
  cli.answers["features/variables/queries:listWithAccess"] = () =>
    pulled.variables.map((variable) => ({ ...variable, hasAccess: true }));

  const { code, stdout, hung } = await cli.run([
    "run",
    "--",
    "sh",
    "-c",
    'echo "got $TOKEN"; exit 7',
  ]);

  expect({ code, hung }).toEqual({ code: 7, hung: false });
  expect(stdout).toContain("got s3cret");
});

it.each([
  ["run", "--no-cache", "--", "sh", "-c", 'echo "got $TOKEN"'],
  ["export", "--no-cache"],
])(
  "writes no copy of the secrets to disk with `%s --no-cache`",
  async (...args) => {
    await using cli = await sandbox();
    cli.link();
    cli.answers["features/variables/values:pullValues"] = () => pulled;
    cli.answers["features/variables/queries:listWithAccess"] = () =>
      pulled.variables.map((variable) => ({ ...variable, hasAccess: true }));
    const cache = join(cli.dir, "../config/run-cache");

    const { code, stdout } = await cli.run(args);
    expect(code).toBe(0);
    expect(stdout).toContain("s3cret");
    expect(existsSync(cache)).toBe(false);

    await cli.run(args.filter((arg) => arg !== "--no-cache"));
    expect(existsSync(cache)).toBe(true);
  }
);

it("takes nothing from files in the current folder", async () => {
  await using cli = await sandbox();
  cli.link();
  writeFileSync(join(cli.dir, ".env"), "ONLY_IN_DOTENV=leaked\n");
  writeFileSync(join(cli.dir, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
  writeFileSync(join(cli.dir, "evil.ts"), 'console.log("EVIL");\n');
  cli.answers["features/variables/values:pullValues"] = () => pulled;
  cli.answers["features/variables/queries:listWithAccess"] = () =>
    pulled.variables.map((variable) => ({ ...variable, hasAccess: true }));

  const { code, stdout } = await cli.run([
    "run",
    "--",
    "sh",
    "-c",
    'echo "dotenv=[$ONLY_IN_DOTENV]"',
  ]);

  expect(code).toBe(0);
  expect(stdout).toContain("dotenv=[]");
  expect(stdout).not.toContain("EVIL");
});

it("installs a worktree hook that calls this copy of the CLI", async () => {
  await using cli = await sandbox();
  mkdirSync(join(cli.dir, ".git/hooks"));
  const init = ["init", "-o", "acme", "-p", "web", "-e", "development"];

  expect(await cli.run(init)).toMatchObject({ code: 0 });

  const hook = readFileSync(join(cli.dir, ".git/hooks/post-checkout"), "utf8");
  const paths = [...hook.matchAll(/\[ -[xf] '(.+?)' \]/g)].map(([, p]) => p);
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) expect(() => readFileSync(path)).not.toThrow();
  expect((await cli.run(["doctor"])).stdout).toMatch(
    /ok\s+New git worktrees get secrets/
  );
});
