import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { developerFor, type PersonName, type World } from "../world";
import { row } from "./grid";

const { mutations, queries, members, protection } = api.features.projects;
const LEADERS = ["owner", "pm", "lead"] as const;

const listProjects = (world: World) =>
  world.owner.convex.query(queries.listWithStats, {
    organizationId: world.organizationId,
  });

const find = async (world: World, id: Id<"projects">) =>
  (await listProjects(world)).find((project) => project._id === id);

/** A project of its own, with the person on it when they are on the first. */
async function addProject(world: World, person: PersonName) {
  const { convex } = world.owner;
  const projectId = await convex.mutation(mutations.create, {
    organizationId: world.organizationId,
    name: `Project ${person}`,
    slug: `project-${person}`,
  });
  if (!["owner", "colleague", "stranger"].includes(person)) {
    await convex.mutation(members.addMember, {
      projectId,
      userId: world[person].userId,
    });
  }
  return projectId;
}

row({
  resource: "Projects",
  action: "create",
  yes: ["owner", "pm"],
  prepare: async (_world, person) => `new-${person}`,
  attempt: (person, slug, world) =>
    person.convex.mutation(mutations.create, {
      organizationId: world.organizationId,
      name: slug,
      slug,
    }),
  happened: async (world, slug) =>
    (await listProjects(world)).some((project) => project.slug === slug),
});

row({
  resource: "Projects",
  action: "rename",
  yes: ["owner", "pm"],
  prepare: addProject,
  attempt: (person, projectId) =>
    person.convex.mutation(mutations.update, { projectId, name: "After" }),
  happened: async (world, id) => (await find(world, id))?.name === "After",
});

row({
  resource: "Projects",
  action: "protect production",
  yes: LEADERS,
  prepare: addProject,
  attempt: (person, projectId) =>
    person.convex.mutation(protection.setProtection, {
      projectId,
      environments: ["production"],
    }),
  happened: async (world, id) =>
    Boolean((await find(world, id))?.protection?.environments.length),
});

row({
  resource: "Projects",
  action: "delete",
  yes: ["owner"],
  prepare: addProject,
  attempt: (person, projectId) =>
    person.convex.mutation(mutations.remove, { projectId }),
  happened: async (world, id) => !(await find(world, id)),
});

row({
  resource: "People",
  action: "add a developer to a project",
  yes: LEADERS,
  prepare: async (world, person) => ({
    projectId: await addProject(world, person),
    userId: await developerFor(world, person, LEADERS),
  }),
  attempt: (person, item) => person.convex.mutation(members.addMember, item),
  happened: async (world, { projectId, userId }) =>
    (await world.owner.convex.query(members.listByProject, { projectId })).some(
      (member) => member.userId === userId
    ),
});
