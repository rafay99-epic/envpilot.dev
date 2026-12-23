import { randomUUID } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { CONVEX_URL, WORKOS_URL } from "./stack/config";

/** Members of the project, by the role they hold in the organization. */
const ROLES = {
  pm: "project_manager",
  lead: "team_lead",
  dev: "developer",
  editor: "editor",
  viewer: "viewer",
} as const;

export const PEOPLE = [
  "owner",
  "pm",
  "lead",
  "dev",
  "editor",
  "viewer",
  /** A team lead in the organization who is not on the project. */
  "colleague",
  /** Owns a different organization. */
  "stranger",
] as const;
export type PersonName = (typeof PEOPLE)[number];

/** Everybody who can open the project. */
export const MEMBERS = [
  "owner",
  "pm",
  "lead",
  "dev",
  "editor",
  "viewer",
] as const satisfies readonly PersonName[];

export type Person = {
  name: PersonName;
  /** What the test sign-in page asks for. */
  workosId: string;
  userId: Id<"users">;
  email: string;
  /** Calls Convex signed in as this person, the way every client does. */
  convex: ConvexHttpClient;
};

export type World = Record<PersonName, Person> & {
  id: string;
  organizationId: Id<"organizations">;
  organizationName: string;
  projectId: Id<"projects">;
  projectSlug: string;
};

async function control<T>(name: string, body: object): Promise<T> {
  const response = await fetch(`${WORKOS_URL}/test/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Test stack: ${name} failed`);
  return (await response.json()) as T;
}

/** An access token for one person; `resource` makes it an MCP token. */
export async function tokenFor(
  workosId: string,
  resource?: string
): Promise<string> {
  const body = { user: workosId, resource };
  return (await control<{ token: string }>("token", body)).token;
}

/** Signs a new person in for the first time. */
export async function signUp(name: PersonName, group: string): Promise<Person> {
  const workosId = `user_${name}_${group}`;
  const convex = new ConvexHttpClient(CONVEX_URL, { logger: false });
  convex.setAuth(await tokenFor(workosId));
  const user = await convex.action(api.features.users.users.syncFromWorkos, {});
  if (!user) throw new Error(`Could not sign up ${workosId}`);
  return { name, workosId, userId: user._id, email: user.email, convex };
}

/** Invites a person and accepts for them, as the product does. */
export async function join(
  owner: Person,
  person: Person,
  invitation: {
    organizationId: Id<"organizations">;
    role: string;
    projectIds?: Id<"projects">[];
  }
): Promise<void> {
  const { token } = await owner.convex.mutation(
    api.features.organizations.invitations.create,
    { email: person.email, ...invitation }
  );
  await person.convex.mutation(api.features.organizations.invitations.accept, {
    token,
  });
}

const targets = new Map<string, Promise<Id<"users">>>();

/**
 * A developer for `person` to act on. The people in `own` each get one to
 * themselves; the rest share one, because an organization can only send ten
 * invitations a minute and nothing should happen to theirs.
 */
export function developerFor(
  world: World,
  person: PersonName,
  own: readonly PersonName[]
): Promise<Id<"users">> {
  const name = own.includes(person) ? person : "stranger";
  const key = `${world.id}:${name}`;
  let target = targets.get(key);
  if (!target) {
    target = (async () => {
      const newcomer = await signUp(name, `${world.id}x`);
      await join(world.owner, newcomer, {
        organizationId: world.organizationId,
        role: "developer",
      });
      return newcomer.userId;
    })();
    targets.set(key, target);
  }
  return target;
}

/**
 * A new organization on the pro plan with one project and one person per
 * role. Every test makes its own, so tests share no data and need no cleanup.
 */
export async function createWorld(): Promise<World> {
  const id = randomUUID().slice(0, 8);
  const people = Object.fromEntries(
    await Promise.all(
      PEOPLE.map(async (name) => [name, await signUp(name, id)] as const)
    )
  ) as Record<PersonName, Person>;
  const { owner, stranger } = people;

  const organizationName = `Acme ${id}`;
  const [organizationId] = await Promise.all([
    owner.convex.mutation(api.features.organizations.mutations.create, {
      name: organizationName,
      slug: `acme-${id}`,
    }),
    stranger.convex.mutation(api.features.organizations.mutations.create, {
      name: `Other ${id}`,
      slug: `other-${id}`,
    }),
  ]);
  await control("pro", { email: owner.email });

  const projectSlug = `site-${id}`;
  const projectId = await owner.convex.mutation(
    api.features.projects.mutations.create,
    { organizationId, name: `Site ${id}`, slug: projectSlug }
  );
  const roles = Object.keys(ROLES) as Array<keyof typeof ROLES>;
  await Promise.all([
    ...roles.map((name) =>
      join(owner, people[name], {
        organizationId,
        role: ROLES[name],
        projectIds: [projectId],
      })
    ),
    join(owner, people.colleague, { organizationId, role: ROLES.lead }),
  ]);

  return {
    ...people,
    id,
    organizationId,
    organizationName,
    projectId,
    projectSlug,
  };
}
