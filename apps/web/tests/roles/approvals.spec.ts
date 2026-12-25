import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { createWorld, type PersonName, type World } from "../world";
import { row } from "./grid";

const { values } = api.features.variables;
const { mutations: requests } = api.features.changeRequests;

const LEADERS = ["owner", "pm", "lead"] as const;
const resource = "Protected production";

const protect = (world: World) =>
  world.owner.convex.mutation(api.features.projects.protection.setProtection, {
    projectId: world.projectId,
    environments: ["production"],
  });

async function addLive(world: World, person: PersonName) {
  const key = `KEY_${person.toUpperCase()}`;
  const result = await world.owner.convex.action(values.createWithValue, {
    projectId: world.projectId,
    key,
    value: "before",
    environments: ["production"],
    override: true,
  });
  if (!("_id" in result)) throw new Error("Expected a direct write");
  return { id: result._id, key };
}

const propose = (
  world: World,
  person: PersonName,
  variableId: Id<"environmentVariables">
) =>
  world[person].convex.action(
    api.features.changeRequests.actions.createVariableChange,
    {
      projectId: world.projectId,
      kind: "update",
      variableId,
      value: "after",
      source: "web",
    }
  );

async function valueOf(world: World, key: string) {
  const { variables } = await world.owner.convex.action(values.pullValues, {
    projectId: world.projectId,
  });
  return variables.find((variable) => variable.key === key)?.value;
}

row({
  resource,
  action: "change a value",
  yes: [],
  request: { who: LEADERS, target: ({ id }) => id },
  setUp: protect,
  prepare: addLive,
  attempt: (person, { id }) =>
    person.convex.action(values.updateWithValue, {
      variableId: id,
      value: "after",
    }),
  happened: async (world, { key }) => (await valueOf(world, key)) === "after",
});

row({
  resource,
  action: "approve somebody's change",
  yes: LEADERS,
  setUp: protect,
  prepare: async (world, person) => {
    const { id, key } = await addLive(world, person);
    const author = person === "owner" ? "pm" : "owner";
    const { requestId } = await propose(world, author, id);
    return { requestId, key };
  },
  attempt: (person, { requestId }) =>
    person.convex.mutation(requests.review, { requestId, decision: "approve" }),
  happened: async (world, { key }) => (await valueOf(world, key)) === "after",
});

test("nobody approves their own change, the owner included", async () => {
  const world = await createWorld();
  await protect(world);
  for (const person of LEADERS) {
    const { id, key } = await addLive(world, person);
    const { requestId } = await propose(world, person, id);
    await expect(
      world[person].convex.mutation(requests.review, {
        requestId,
        decision: "approve",
      })
    ).rejects.toThrow("cannot approve your own");
    expect(await valueOf(world, key)).toBe("before");
  }
});
