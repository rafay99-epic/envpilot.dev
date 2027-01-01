import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";

import { createWorld, type World } from "../world";

const DAY_MS = 24 * 60 * 60 * 1000;

const link = (world: World, deviceId: string, expiresInDays = 30) =>
  world.lead.convex.mutation(api.features.users.projectAccess.linkExtension, {
    projectId: world.projectId,
    deviceId,
    deviceName: deviceId,
    expiresInDays,
  });
const links = (world: World) =>
  world.lead.convex.query(api.features.users.projectAccess.listForCaller, {});
const eventsFor = (world: World, deviceId?: string) =>
  world.lead.convex.query(
    api.features.permissions.revocationEvents.listMine,
    deviceId ? { deviceId } : {}
  );

test("revoking one machine tells only that machine", async () => {
  const world = await createWorld();
  const laptop = await link(world, "laptop");
  await link(world, "desktop");

  await world.owner.convex.mutation(
    api.features.organizations.memberSessions.revokeMemberExtensionSession,
    {
      organizationId: world.organizationId,
      projectAccessId: laptop.accessId,
    }
  );

  expect(await eventsFor(world, "laptop")).toHaveLength(1);
  expect(await eventsFor(world, "desktop")).toHaveLength(0);
  expect(await eventsFor(world)).toHaveLength(1);
  expect((await links(world)).map((row) => row.deviceId)).toEqual(["desktop"]);
});

test("renewing extends this machine's links and never revives a revoked one", async () => {
  const world = await createWorld();
  await link(world, "laptop", 2);
  await link(world, "desktop", 2);
  const renew = (deviceId: string, projectIds = [world.projectId]) =>
    world.lead.convex.mutation(
      api.features.users.projectAccess.renewForCaller,
      { deviceId, projectIds }
    );

  expect(await renew("laptop", [])).toEqual({ renewed: 0 });
  expect(await renew("laptop")).toEqual({ renewed: 1 });
  expect(await renew("laptop")).toEqual({ renewed: 0 });
  const daysLeft = Object.fromEntries(
    (await links(world)).map((row) => [
      row.deviceId,
      Math.round((row.expiresAt - Date.now()) / DAY_MS),
    ])
  );
  expect(daysLeft).toEqual({ laptop: 30, desktop: 2 });

  await world.owner.convex.mutation(
    api.features.projects.members.removeMember,
    { projectId: world.projectId, userId: world.lead.userId }
  );
  expect(await renew("desktop")).toEqual({ renewed: 0 });
  expect(await links(world)).toEqual([]);
});

test("a person lists only their own project assignments", async () => {
  const world = await createWorld();
  const mine = (name: "lead" | "colleague") =>
    world[name].convex.query(api.features.projects.members.listForCaller, {});

  expect((await mine("lead")).map((row) => row.projectId)).toEqual([
    world.projectId,
  ]);
  expect(await mine("colleague")).toEqual([]);

  await world.owner.convex.mutation(
    api.features.projects.members.setMemberEnvironments,
    {
      projectId: world.projectId,
      userId: world.dev.userId,
      environments: ["development"],
    }
  );
  expect(
    await world.dev.convex.query(
      api.features.projects.members.listForCaller,
      {}
    )
  ).toEqual([{ projectId: world.projectId, environments: ["development"] }]);
});
