import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";

import { createWorld, type World } from "../world";

/** What a team lead can still see of a project they used to work on. */
async function seenByLead(world: World): Promise<string[]> {
  const { convex } = world.lead;
  try {
    const { variables } = await convex.action(
      api.features.variables.values.pullValues,
      { projectId: world.projectId }
    );
    return variables.map((variable) => variable.key);
  } catch {
    return [];
  }
}

const LOSSES: Record<string, (world: World) => Promise<unknown>> = {
  "suspended from the organization": (world) =>
    world.owner.convex.mutation(
      api.features.organizations.securityHold.suspendMemberAccess,
      {
        organizationId: world.organizationId,
        targetUserId: world.lead.userId,
      }
    ),
  "removed from the organization": (world) =>
    world.owner.convex.mutation(
      api.features.organizations.mutations.removeMember,
      { organizationId: world.organizationId, userId: world.lead.userId }
    ),
  "taken off the project": (world) =>
    world.owner.convex.mutation(api.features.projects.members.removeMember, {
      projectId: world.projectId,
      userId: world.lead.userId,
    }),
};

for (const [how, lose] of Object.entries(LOSSES)) {
  test(`a person ${how} reads nothing at once`, async () => {
    const world = await createWorld();
    await world.lead.convex.action(
      api.features.variables.values.createWithValue,
      {
        projectId: world.projectId,
        key: "SECRET",
        value: "1",
        environments: ["development"],
      }
    );
    expect(await seenByLead(world)).toEqual(["SECRET"]);
    await lose(world);
    expect(await seenByLead(world)).toEqual([]);
  });
}
