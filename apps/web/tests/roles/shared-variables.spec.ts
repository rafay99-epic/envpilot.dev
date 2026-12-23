import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import type { PersonName, World } from "../world";
import { row, visible } from "./grid";

const { actions, mutations, queries } = api.features.shared;
const LEADERS = ["owner", "pm", "lead"] as const;
const resource = "Shared variables";

async function addShared(world: World, person: PersonName, reach?: "all") {
  const key = `SHARED_${person.toUpperCase()}`;
  const { projectId } = world;
  await world.owner.convex.action(actions.create, {
    projectId,
    key,
    value: "before",
    environments: ["development"],
    reach: reach ? { all: true } : { projectIds: [projectId] },
    replaceTheirs: [],
  });
  const id = (await list(world)).find(
    (shared) => shared.key === key
  )?.variableId;
  if (!id) throw new Error(`${key} was not shared`);
  return { id, key };
}

const list = async (world: World) =>
  (
    await world.owner.convex.query(queries.forProject, {
      projectId: world.projectId,
    })
  ).rows;

async function valueFor(world: World, person: PersonName, key: string) {
  const { variables } = await world[person].convex.action(
    api.features.variables.values.pullValues,
    { projectId: world.projectId }
  );
  return variables.find((variable) => variable.key === key)?.value;
}

const edit = (
  person: World[PersonName],
  world: World,
  variableId: Id<"environmentVariables">
) =>
  person.convex.action(actions.update, {
    variableId,
    viaProjectId: world.projectId,
    value: "after",
    scope: "all",
  });

row({
  resource,
  action: "read the value",
  yes: [...LEADERS, "editor", "viewer"],
  prepare: (world, person) => addShared(world, person),
  attempt: async (person, { key }, world) =>
    visible((await valueFor(world, person.name, key)) === "before"),
});

row({
  resource,
  action: "share with their project",
  yes: [...LEADERS, "editor", "dev"],
  prepare: async (_world, person) => `SHARED_${person.toUpperCase()}`,
  attempt: (person, key, world) =>
    person.convex.action(actions.create, {
      projectId: world.projectId,
      key,
      value: "secret",
      environments: ["development"],
      reach: { projectIds: [world.projectId] },
      replaceTheirs: [],
    }),
  happened: async (world, key) =>
    (await valueFor(world, "owner", key)) === "secret",
});

/** One more project, which only the owner can open. */
const addOwnersProject = (world: World) =>
  world.owner.convex.mutation(api.features.projects.mutations.create, {
    organizationId: world.organizationId,
    name: "Owner only",
    slug: "owner-only",
  });

row({
  resource,
  action: "share with every project",
  yes: ["owner"],
  setUp: addOwnersProject,
  prepare: async (_world, person) => `SHARED_${person.toUpperCase()}`,
  attempt: (person, key, world) =>
    person.convex.action(actions.create, {
      projectId: world.projectId,
      key,
      value: "secret",
      environments: ["development"],
      reach: { all: true },
      replaceTheirs: [],
    }),
  happened: async (world, key) =>
    (await valueFor(world, "owner", key)) === "secret",
});

row({
  resource,
  action: "edit for their project",
  yes: [...LEADERS, "editor"],
  prepare: (world, person) => addShared(world, person),
  attempt: (person, { id }, world) => edit(person, world, id),
  happened: async (world, { key }) =>
    (await valueFor(world, "owner", key)) === "after",
});

row({
  resource,
  action: "edit for every project",
  yes: ["owner"],
  setUp: addOwnersProject,
  prepare: (world, person) => addShared(world, person, "all"),
  attempt: (person, { id }, world) => edit(person, world, id),
  happened: async (world, { key }) =>
    (await valueFor(world, "owner", key)) === "after",
});

row({
  resource,
  action: "delete",
  yes: [...LEADERS, "editor"],
  prepare: (world, person) => addShared(world, person),
  attempt: (person, { id }) =>
    person.convex.mutation(mutations.remove, { variableId: id }),
  happened: async (world, { id }) =>
    !(await list(world)).some((shared) => shared.variableId === id),
});
