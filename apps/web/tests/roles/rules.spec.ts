import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";

import { createWorld, type World } from "../world";

const { variables, organizations, docs } = api.features;

const add = (world: World, value: string, environments: string[]) =>
  world.owner.convex.action(variables.values.createWithValue, {
    projectId: world.projectId,
    key: "DATABASE_URL",
    value,
    environments,
  });

async function valueIn(world: World, environment: string) {
  const { variables: found } = await world.owner.convex.action(
    variables.values.pullValues,
    { projectId: world.projectId, environment }
  );
  return found.map((variable) => variable.value);
}

test("a key has one value per environment, however it is written", async () => {
  const world = await createWorld();
  const first = await add(world, "dev", ["development"]);
  await add(world, "prod", ["production"]);
  expect(await valueIn(world, "development")).toEqual(["dev"]);
  expect(await valueIn(world, "production")).toEqual(["prod"]);

  await expect(add(world, "x", ["staging", "production"])).rejects.toThrow(
    "already exists"
  );
  if (!("_id" in first)) throw new Error("Expected a direct write");
  await expect(
    world.owner.convex.action(variables.values.updateWithValue, {
      variableId: first._id,
      environments: ["development", "production"],
    })
  ).rejects.toThrow("already exists");

  // Deleted, replaced, then restored: the old one must not come back on top.
  await world.owner.convex.mutation(variables.mutations.remove, {
    variableId: first._id,
  });
  await add(world, "new", ["development"]);
  await expect(
    world.owner.convex.mutation(variables.mutations.restore, {
      variableId: first._id,
    })
  ).rejects.toThrow("already exists");
  expect(await valueIn(world, "development")).toEqual(["new"]);
});

test("rolling back brings the earlier value back", async () => {
  const world = await createWorld();
  const created = await add(world, "one", ["development"]);
  if (!("_id" in created)) throw new Error("Expected a direct write");
  const { convex } = world.owner;
  const variableId = created._id;
  await convex.action(variables.values.updateWithValue, {
    variableId,
    value: "two",
  });
  await convex.mutation(variables.mutations.rollback, {
    variableId,
    targetVersion: 1,
  });
  expect(await valueIn(world, "development")).toEqual(["one"]);
});

test("an organization always keeps an owner", async () => {
  const world = await createWorld();
  const target = {
    organizationId: world.organizationId,
    userId: world.owner.userId,
  };
  const { convex } = world.owner;
  await expect(
    convex.mutation(organizations.mutations.removeMember, target)
  ).rejects.toThrow("last owner");
  await expect(
    convex.mutation(organizations.mutations.updateMemberRole, {
      ...target,
      newRole: "developer",
    })
  ).rejects.toThrow("last owner");
});

test("unpublishing a page kills its public link", async () => {
  const world = await createWorld();
  const { convex } = world.owner;
  const { docId } = await convex.mutation(docs.mutations.create, {
    projectId: world.projectId,
    module: "Guides",
    type: "guide",
    title: "Runbook",
    body: "Hello",
  });
  await convex.mutation(docs.mutations.publish, { docId });
  const token = `dshr_${randomBytes(32).toString("hex")}`;
  await convex.mutation(docs.shares.createPublicLink, {
    docId,
    token,
    ttlMs: 60 * 60 * 1000,
  });
  const read = async () =>
    JSON.stringify(
      await convex.mutation(docs.shares.readSharedByToken, { token })
    );
  expect(await read()).toContain("Runbook");
  await convex.mutation(docs.mutations.unpublish, { docId });
  expect(await read()).not.toContain("Runbook");
});
