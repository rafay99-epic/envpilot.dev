import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import type { PersonName, World } from "../world";
import { row, visible } from "./grid";

const { values, mutations, queries } = api.features.files;

const pathFor = (person: PersonName) => `certs/${person}.pem`;

async function addFile(world: World, path: string, environment: string) {
  const result = await world.owner.convex.action(values.uploadFile, {
    projectId: world.projectId,
    name: path.split("/")[1],
    path,
    content: btoa("before"),
    environments: [environment],
  });
  if (!("fileId" in result)) throw new Error("Expected a direct write");
  return { id: result.fileId, path };
}

const find = async (world: World, id: Id<"projectFiles">) =>
  (
    await world.owner.convex.query(queries.list, { projectId: world.projectId })
  ).find((file) => file._id === id);

for (const environment of ["development", "staging", "production"]) {
  const writers: PersonName[] = [
    "owner",
    "pm",
    "lead",
    ...(environment === "production" ? [] : (["editor"] as const)),
  ];
  const base = { resource: "Secret files", environment };

  row({
    ...base,
    action: "upload",
    yes: environment === "development" ? [...writers, "dev"] : writers,
    prepare: async (_world, person) => pathFor(person),
    attempt: (person, path, world) =>
      person.convex.action(values.uploadFile, {
        projectId: world.projectId,
        name: path.split("/")[1],
        path,
        content: btoa("secret"),
        environments: [environment],
      }),
    happened: async (world, path) =>
      (
        await world.owner.convex.query(queries.list, {
          projectId: world.projectId,
        })
      ).some((file) => file.path === path),
  });

  row({
    ...base,
    action: "read the contents",
    yes: [...writers, "viewer"],
    prepare: (world, person) => addFile(world, pathFor(person), environment),
    attempt: async (person, { id }) => {
      const file = await person.convex.action(values.getFileContent, {
        fileId: id,
      });
      visible(atob(file.content) === "before");
    },
  });

  row({
    ...base,
    action: "edit",
    yes: writers,
    prepare: (world, person) => addFile(world, pathFor(person), environment),
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.update, {
        fileId: id,
        description: "after",
      }),
    happened: async (world, { id }) =>
      (await find(world, id))?.description === "after",
  });

  row({
    ...base,
    action: "delete",
    yes: writers,
    prepare: (world, person) => addFile(world, pathFor(person), environment),
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.remove, { fileId: id }),
    happened: async (world, { id }) => !(await find(world, id)),
  });

  row({
    ...base,
    action: "restore",
    yes: writers,
    prepare: async (world, person) => {
      const file = await addFile(world, pathFor(person), environment);
      await world.owner.convex.mutation(mutations.remove, { fileId: file.id });
      return file;
    },
    attempt: (person, { id }) =>
      person.convex.mutation(mutations.restore, { fileId: id }),
    happened: async (world, { id }) => Boolean(await find(world, id)),
  });
}
