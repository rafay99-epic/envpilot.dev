import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";

import { WEB_URL } from "../stack/config";
import { createWorld } from "../world";

test.use({ baseURL: WEB_URL });

test("an API key reads its own environment and nothing else", async ({
  request,
}) => {
  const world = await createWorld();
  const { convex } = world.owner;
  for (const environment of ["development", "production"]) {
    await convex.action(api.features.variables.values.createWithValue, {
      projectId: world.projectId,
      key: "TOKEN",
      value: `${environment}-value`,
      environments: [environment],
    });
  }
  const { keyId, token } = await convex.action(api.features.api.keys.create, {
    organizationId: world.organizationId,
    name: "CI",
    scopeProjects: [world.projectId],
    scopeEnvironments: ["development"],
    scopeResources: ["variables", "projects"],
  });
  const read = (environment: string) =>
    request.get(
      `/api/v1/projects/${world.projectSlug}/variables?environment=${environment}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

  const allowed = await read("development");
  expect(allowed.status()).toBe(200);
  expect(await allowed.json()).toMatchObject({
    variables: [{ key: "TOKEN", value: "development-value" }],
  });
  expect((await read("production")).status()).toBe(403);
  // A typo must not look like an empty project.
  expect((await read("prod")).status()).toBe(400);

  await convex.mutation(api.features.api.keys.revoke, { keyId });
  expect((await read("development")).status()).toBe(401);
});

test("signed-out visitors see the site and are sent to sign in", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto("/changelog");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto("/dashboard");
  await expect(
    page.getByRole("heading", { name: "Test sign-in" })
  ).toBeVisible();
});

test("the version manifest never locks every client out", async ({
  request,
}) => {
  const response = await request.get("/api/version", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  const manifest = (await response.json()) as Record<string, string>;
  const parts = (version: string) => version.split(".").map(Number);
  for (const [minimum, latest] of [
    ["minCli", "cli"],
    ["minExtension", "extension"],
    ["minJetbrains", "jetbrains"],
  ]) {
    const [min, max] = [parts(manifest[minimum]), parts(manifest[latest])];
    const differs = min.findIndex((part, index) => part !== max[index]);
    expect(
      differs === -1 || min[differs] < max[differs],
      `${minimum} ${manifest[minimum]} is above ${manifest[latest]}`
    ).toBe(true);
  }
});

test("old blog and docs addresses still lead somewhere", async ({
  request,
}) => {
  for (const [from, to] of [
    ["/blog/some-post", "https://blog.envpilot.dev/some-post"],
    ["/docs/cli", "https://docs.envpilot.dev/cli"],
    ["/llms.txt", "https://docs.envpilot.dev/llms.txt"],
  ]) {
    const response = await request.get(from, { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(response.headers().location).toBe(to);
  }
});
