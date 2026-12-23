import { api } from "@convex/_generated/api";

import { developerFor, type World } from "../world";
import { row, visible } from "./grid";

const { mutations, queries, invitations, securityHold } =
  api.features.organizations;
const { tags } = api.features.projects;

const memberOf = async (world: World, userId: string) =>
  (
    await world.owner.convex.query(queries.getMembersForCurrentUser, {
      organizationId: world.organizationId,
    })
  ).find((member) => member.userId === userId);

row({
  resource: "People",
  action: "invite a developer",
  yes: ["owner", "pm", "lead", "colleague"],
  prepare: async (_world, person) => `new-${person}@example.com`,
  attempt: (person, email, world) =>
    person.convex.mutation(invitations.create, {
      organizationId: world.organizationId,
      email,
      role: "developer",
    }),
  happened: async (world, email) =>
    (
      await world.owner.convex.query(invitations.listPendingByOrganization, {
        organizationId: world.organizationId,
      })
    ).some((invitation) => invitation.email === email),
});

row({
  resource: "People",
  action: "invite an owner",
  yes: ["owner"],
  prepare: async (_world, person) => `boss-${person}@example.com`,
  attempt: (person, email, world) =>
    person.convex.mutation(invitations.create, {
      organizationId: world.organizationId,
      email,
      role: "owner",
    }),
  happened: async (world, email) =>
    (
      await world.owner.convex.query(invitations.listPendingByOrganization, {
        organizationId: world.organizationId,
      })
    ).some((invitation) => invitation.email === email),
});

row({
  resource: "People",
  action: "change a role",
  yes: ["owner"],
  prepare: (world, person) => developerFor(world, person, ["owner"]),
  attempt: (person, userId, world) =>
    person.convex.mutation(mutations.updateMemberRole, {
      organizationId: world.organizationId,
      userId,
      newRole: "team_lead",
    }),
  happened: async (world, userId) =>
    (await memberOf(world, userId))?.role === "team_lead",
});

row({
  resource: "People",
  action: "suspend a developer",
  yes: ["owner", "pm"],
  prepare: (world, person) => developerFor(world, person, ["owner", "pm"]),
  attempt: (person, targetUserId, world) =>
    person.convex.mutation(securityHold.suspendMemberAccess, {
      organizationId: world.organizationId,
      targetUserId,
    }),
  happened: async (world, userId) =>
    (await memberOf(world, userId))?.status === "suspended",
});

row({
  resource: "People",
  action: "remove a developer",
  yes: ["owner", "pm"],
  prepare: (world, person) => developerFor(world, person, ["owner", "pm"]),
  attempt: (person, userId, world) =>
    person.convex.mutation(mutations.removeMember, {
      organizationId: world.organizationId,
      userId,
    }),
  happened: async (world, userId) => !(await memberOf(world, userId)),
});

row({
  resource: "Organization",
  action: "rename",
  yes: ["owner"],
  prepare: async (_world, person) => `Renamed by ${person}`,
  attempt: (person, name, world) =>
    person.convex.mutation(mutations.update, {
      organizationId: world.organizationId,
      name,
    }),
});

row({
  resource: "Organization",
  action: "read the audit log",
  yes: ["owner", "pm", "lead", "colleague"],
  prepare: async () => null,
  attempt: async (person, _item, world) =>
    visible(
      (
        await person.convex.query(
          api.features.audit.queries.listByOrganization,
          {
            organizationId: world.organizationId,
          }
        )
      ).length > 0
    ),
});

row({
  resource: "Organization",
  action: "create a tag",
  yes: ["owner", "pm", "lead", "dev", "editor", "colleague"],
  prepare: async (_world, person) => `tag-${person}`,
  attempt: (person, name, world) =>
    person.convex.mutation(tags.create, {
      organizationId: world.organizationId,
      name,
      color: "#22c55e",
    }),
  happened: async (world, name) =>
    (
      await world.owner.convex.query(tags.listByOrganization, {
        organizationId: world.organizationId,
      })
    ).tags.some((tag) => tag.name === name),
});
