import { expect, test } from "@playwright/test";
import { api } from "@convex/_generated/api";
import { ConvexError } from "convex/values";

import { PEOPLE, createWorld, type PersonName, type World } from "../world";

/**
 * yes: it happened. request: a change request was filed and nothing changed
 * yet. no: refused, with a reason the person can read, and nothing changed.
 */
export type Outcome = "yes" | "request" | "no";

export type Cell = {
  person: PersonName;
  expected: Outcome;
  got: Outcome | "broken";
  detail: string;
};
export type GridRow = {
  resource: string;
  action: string;
  environment?: string;
  cells: Cell[];
};
/** The attachment the report reads its grid from. */
export const GRID_ATTACHMENT = "role-grid";

type Row<Item> = {
  resource: string;
  action: string;
  environment?: string;
  /** Who can. Written by hand: deriving it from the code would test nothing. */
  yes: readonly PersonName[];
  /** Who gets a change request instead, and the id it should be about. */
  request?: { who: readonly PersonName[]; target: (item: Item) => string };
  setUp?: (world: World) => Promise<unknown>;
  /** Makes a fresh target for each person, usually as the owner. */
  prepare: (world: World, person: PersonName) => Promise<Item>;
  attempt: (
    person: World[PersonName],
    item: Item,
    world: World
  ) => Promise<unknown>;
  /**
   * Looks, as somebody who can see it, whether the change is really there.
   * Left out for reads, which change nothing.
   */
  happened?: (world: World, item: Item) => Promise<boolean>;
};

/** For lists that leave out what the person may not see. */
export function visible<T>(found: T | undefined | null | false): T {
  if (!found) throw new ConvexError("Not shown to them");
  return found;
}

/** The id of the change request an answer says it filed, if it says so. */
function filedRequest(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  if (!("requested" in result) || result.requested !== true) return undefined;
  return "requestId" in result ? String(result.requestId) : "missing";
}

/** Whether that request is really waiting, from this person, about `target`. */
async function isWaiting(
  world: World,
  person: PersonName,
  requestId: string,
  target: string | undefined
): Promise<boolean> {
  const pending = await world.owner.convex.query(
    api.features.changeRequests.queries.listForProject,
    { projectId: world.projectId, status: "pending" }
  );
  return pending.some(
    (request) =>
      request._id === requestId &&
      request.requestedBy === world[person].userId &&
      request.targetId === target
  );
}

async function runCell<Item>(
  row: Row<Item>,
  world: World,
  person: PersonName,
  item: Item
): Promise<Cell> {
  const expected: Outcome = row.yes.includes(person)
    ? "yes"
    : row.request?.who.includes(person)
      ? "request"
      : "no";
  const cell = (got: Cell["got"], detail: string): Cell => ({
    person,
    expected,
    got,
    detail,
  });

  let outcome: Outcome;
  let detail: string;
  try {
    const result = await row.attempt(world[person], item, world);
    const requestId = filedRequest(result);
    outcome = requestId ? "request" : "yes";
    detail = requestId ? "Filed a change request" : "Done";
    if (
      requestId &&
      !(await isWaiting(world, person, requestId, row.request?.target(item)))
    ) {
      return cell("broken", "It said a request was filed, but none is waiting");
    }
  } catch (error) {
    outcome = "no";
    detail =
      error instanceof ConvexError
        ? String(error.data)
        : String(error).slice(0, 300);
    // Anything else is a crash, or a refusal production would hide behind
    // "Server Error".
    if (!(error instanceof ConvexError)) return cell("broken", detail);
  }

  const happened = row.happened
    ? await row.happened(world, item)
    : outcome === "yes";
  if (happened !== (outcome === "yes")) {
    return cell(
      "broken",
      happened
        ? `It still happened, although the answer was: ${detail}`
        : "It said done, but nothing changed"
    );
  }
  return cell(outcome, detail);
}

/** One line of the grid: every person tries the same thing. */
export function row<Item>(definition: Row<Item>): void {
  const { resource, action, environment } = definition;
  const title = [resource, action, environment].filter(Boolean).join(" / ");
  test(title, async ({}, testInfo) => {
    const world = await createWorld();
    await definition.setUp?.(world);
    // One at a time: it is mostly the owner doing this, and eight writes at
    // once from one person collide on their rate limit.
    const items: Array<[PersonName, Item]> = [];
    for (const person of PEOPLE) {
      items.push([person, await definition.prepare(world, person)]);
    }
    const cells = await Promise.all(
      items.map(([person, item]) => runCell(definition, world, person, item))
    );
    const grid: GridRow = { resource, action, environment, cells };
    await testInfo.attach(GRID_ATTACHMENT, {
      body: JSON.stringify(grid),
      contentType: "application/json",
    });
    for (const { person, expected, got, detail } of cells) {
      expect.soft(got, `${title} as ${person}: ${detail}`).toBe(expected);
    }
  });
}
