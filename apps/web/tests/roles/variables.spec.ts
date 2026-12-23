import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import type { PersonName, World } from "../world";
import { row, visible } from "./grid";

const { values, mutations, queries } = api.features.variables;

const keyFor = (person: PersonName) => `KEY_${person.toUpperCase()}`;

async function addVariable(world: World, key: string, environment: string) {
  const result = await world.owner.convex.action(values.createWithValue, {
    projectId: world.projectId,
    key,
    value: "before",
    environments: [environment],
  });
  if (!("_id" in result)) throw new Error("Expected a direct write");
  return { id: result._id, key };
}

const list = (world: World) =>
  world.owner.convex.query(queries.listWithAccess, {
    projectId: world.projectId,
  });

const isLive = async (world: World, id: Id<"environmentVariables">) =>
  (await list(world)).some((variable) => variable._id === id);

async function valueOf(world: World, key: string) {
  const { variables } = await world.owner.convex.action(values.pullValues, {
    projectId: world.projectId,
  });
  return variables.find((variable) => variable.key === key)?.value;
}

const LEADERS = ["owner", "pm", "lead"] as const;

for (const environment of ["development", "staging", "production"]) {
  const inDevelopment = environment === "development";
  const writers: PersonName[] = [
    ...LEADERS,
    ...(environment === "production" ? [] : (["editor"] as const)),
  ];
  const base = { resource: "Variables", environment };

  row({
    ...base,
    action: "add",
    yes: inDevelopment ? [...writers, "dev"] : writers,
    prepare: async (_world, person) => keyFor(person),
    attempt: (person, key, world) =>
      person.convex.action(values.createWithValue, {
        projectId: world.projectId,
        key,
        value: "secret",
        environments: [environment],
      }),
    happened: async (world, key) => (await valueOf(world, key)) === "secret",
  });

  row({
    ...base,
    action: "read the value",
    // Developers read a value once they are given access to it.
    yes: [...writers, "viewer"],
    prepare: (world, person) => addVariable(world, keyFor(person), environment),
    attempt: async (person, { key }, world) => {
      const { variables } = await person.convex.action(values.pullValues, {
        projectId: world.projectId,
        environment,
      });
      visible(variables.find((v) => v.key === key && v.value === "before"));
    },
  });

  row({
    ...base,
    action: "edit",
    yes: writers,
    prepare: (world, person) => addVariable(world, keyFor(person), environment),
    attempt: (person, { id }) =>
      person.convex.action(values.updateWithValue, {
        variableId: id,
        value: "after",
      }),
    happened: async (world, { key }) => (await valueOf(world, key)) === "after",
  });

  row({
    ...base,
    action: "delete",
    yes: writers,
    prepare: (world, person) => addVariable(world, keyFor(person), environment),
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.remove, { variableId: id }),
    happened: async (world, { id }) => !(await isLive(world, id)),
  });

  row({
    ...base,
    action: "restore",
    yes: writers,
    prepare: async (world, person) => {
      const item = await addVariable(world, keyFor(person), environment);
      await world.owner.convex.mutation(mutations.remove, {
        variableId: item.id,
      });
      return item;
    },
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.restore, { variableId: id }),
    happened: (world, { id }) => isLive(world, id),
  });
}
