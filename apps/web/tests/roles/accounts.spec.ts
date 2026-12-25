import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import type { PersonName, World } from "../world";
import { row, visible } from "./grid";

const { values, mutations, queries } = api.features.accounts;

async function addAccount(world: World, name: string, environment: string) {
  const result = await world.owner.convex.action(values.createWithCredentials, {
    projectId: world.projectId,
    name,
    username: "user",
    password: "before",
    environments: [environment],
  });
  if (!("accountId" in result)) throw new Error("Expected a direct write");
  return { id: result.accountId, name };
}

const list = (world: World, person: PersonName) =>
  world[person].convex.query(queries.listWithAccess, {
    projectId: world.projectId,
  });

const isLive = async (world: World, id: Id<"projectAccounts">) =>
  (await list(world, "owner")).some((account) => account._id === id);

async function password(world: World, person: PersonName, name: string) {
  const account = (await list(world, person)).find((a) => a.name === name);
  if (!account?.vaultRef) return undefined;
  const { value } = await world[person].convex.action(
    api.features.vault.reveal.reveal,
    { vaultRef: account.vaultRef }
  );
  const credentials: { password: string } = JSON.parse(value);
  return credentials.password;
}

for (const environment of ["development", "staging", "production"]) {
  const writers: PersonName[] = [
    "owner",
    "pm",
    "lead",
    ...(environment === "production" ? [] : (["editor"] as const)),
  ];
  const base = { resource: "Shared accounts", environment };

  row({
    ...base,
    action: "add",
    yes: environment === "development" ? [...writers, "dev"] : writers,
    prepare: async (_world, person) => person,
    attempt: (person, name, world) =>
      person.convex.action(values.createWithCredentials, {
        projectId: world.projectId,
        name,
        username: "user",
        password: "secret",
        environments: [environment],
      }),
    happened: async (world, name) =>
      (await password(world, "owner", name)) === "secret",
  });

  row({
    ...base,
    action: "read the password",
    yes: [...writers, "viewer"],
    prepare: (world, person) => addAccount(world, person, environment),
    attempt: async (person, { name }, world) =>
      visible((await password(world, person.name, name)) === "before"),
  });

  row({
    ...base,
    action: "edit",
    yes: writers,
    prepare: (world, person) => addAccount(world, person, environment),
    attempt: (person, { id }) =>
      person.convex.action(values.updateWithCredentials, {
        accountId: id,
        username: "user",
        password: "after",
      }),
    happened: async (world, { name }) =>
      (await password(world, "owner", name)) === "after",
  });

  row({
    ...base,
    action: "delete",
    yes: writers,
    prepare: (world, person) => addAccount(world, person, environment),
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.remove, {
        accountId: id,
        deletedBy: person.userId,
      }),
    happened: async (world, { id }) => !(await isLive(world, id)),
  });

  row({
    ...base,
    action: "restore",
    yes: writers,
    prepare: async (world, person) => {
      const account = await addAccount(world, person, environment);
      await world.owner.convex.mutation(mutations.remove, {
        accountId: account.id,
        deletedBy: world.owner.userId,
      });
      return account;
    },
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.restore, {
        accountId: id,
        restoredBy: person.userId,
      }),
    happened: (world, { id }) => isLive(world, id),
  });
}
