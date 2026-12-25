import { randomBytes } from "node:crypto";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { MEMBERS, type PersonName, type World } from "../world";
import { row, visible } from "./grid";

const { mutations, queries, shares } = api.features.docs;
const DAY = 24 * 60 * 60 * 1000;

const PUBLISHERS = ["owner", "pm", "lead", "editor"] as const;
const LEADERS = ["owner", "pm", "lead"] as const;

async function addDoc(
  world: World,
  person: PersonName,
  state: "draft" | "published" | "trashed"
): Promise<Id<"docs">> {
  const { convex } = world.owner;
  const { docId } = await convex.mutation(mutations.create, {
    projectId: world.projectId,
    module: "Guides",
    type: "guide",
    title: `Page for ${person}`,
    body: "Hello",
  });
  if (state !== "draft") await convex.mutation(mutations.publish, { docId });
  if (state === "trashed") await convex.mutation(mutations.remove, { docId });
  return docId;
}

const list = (world: World, person: PersonName) =>
  world[person].convex.query(queries.listByProject, {
    projectId: world.projectId,
  });

const statusOf = async (world: World, docId: Id<"docs">) =>
  (await list(world, "owner")).find((doc) => doc._id === docId)?.status;

row({
  resource: "Docs",
  action: "write a draft",
  yes: [...PUBLISHERS, "dev"],
  prepare: async (_world, person) => `Draft by ${person}`,
  attempt: (person, title, world) =>
    person.convex.mutation(mutations.create, {
      projectId: world.projectId,
      module: "Guides",
      type: "guide",
      title,
      body: "Hello",
    }),
  // A draft is private to its author, so its author does the looking.
  happened: async (world, title) =>
    (
      await Promise.all(
        MEMBERS.map((person) => list(world, person).catch(() => []))
      )
    )
      .flat()
      .some((doc) => doc.title === title),
});

row({
  resource: "Docs",
  action: "read a published page",
  yes: [...PUBLISHERS, "dev", "viewer"],
  prepare: (world, person) => addDoc(world, person, "published"),
  attempt: async (person, docId, world) =>
    visible((await list(world, person.name)).find((doc) => doc._id === docId)),
});

row({
  resource: "Docs",
  action: "read somebody's draft",
  yes: PUBLISHERS,
  prepare: (world, person) => addDoc(world, person, "draft"),
  attempt: async (person, docId, world) =>
    visible((await list(world, person.name)).find((doc) => doc._id === docId)),
});

row({
  resource: "Docs",
  action: "edit a published page",
  yes: PUBLISHERS,
  prepare: (world, person) => addDoc(world, person, "published"),
  attempt: (person, docId) =>
    person.convex.mutation(mutations.update, { docId, title: "After" }),
  happened: async (world, docId) =>
    (await list(world, "owner")).some(
      (doc) => doc._id === docId && doc.title === "After"
    ),
});

row({
  resource: "Docs",
  action: "unpublish",
  yes: PUBLISHERS,
  prepare: (world, person) => addDoc(world, person, "published"),
  attempt: (person, docId) =>
    person.convex.mutation(mutations.unpublish, { docId }),
  happened: async (world, docId) => (await statusOf(world, docId)) === "draft",
});

row({
  resource: "Docs",
  action: "delete",
  yes: LEADERS,
  prepare: (world, person) => addDoc(world, person, "published"),
  attempt: (person, docId) =>
    person.convex.mutation(mutations.remove, { docId }),
  happened: async (world, docId) => !(await statusOf(world, docId)),
});

row({
  resource: "Docs",
  action: "restore",
  yes: LEADERS,
  prepare: (world, person) => addDoc(world, person, "trashed"),
  attempt: (person, docId) =>
    person.convex.mutation(mutations.restore, { docId }),
  happened: async (world, docId) => Boolean(await statusOf(world, docId)),
});

row({
  resource: "Docs",
  action: "make a public link",
  yes: ["owner", "pm"],
  prepare: async (world, person) => ({
    docId: await addDoc(world, person, "published"),
    token: `dshr_${randomBytes(32).toString("hex")}`,
  }),
  attempt: (person, { docId, token }) =>
    person.convex.mutation(shares.createPublicLink, {
      docId,
      token,
      ttlMs: DAY,
    }),
  happened: async (world, { docId }) =>
    (await world.owner.convex.query(shares.listForDoc, { docId })).length > 0,
});
