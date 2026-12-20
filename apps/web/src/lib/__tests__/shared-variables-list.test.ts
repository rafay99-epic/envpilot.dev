// The web's half of shared variables: merging the rows that reach a project
// into its own list, and turning the Projects toggles into a reach.
import { describe, expect, it } from "vitest";

import type { Id } from "@convex/_generated/dataModel";
import {
  matchesSharingFilter,
  mergeSharedRows,
  sameReach,
  sharedDeleteOptions,
  sharedToListable,
  toggleReach,
  type ListableRow,
  type SharedRow,
} from "../shared-variables";

const A = "projectA" as Id<"projects">;
const B = "projectB" as Id<"projects">;
const C = "projectC" as Id<"projects">;

function own(id: string, key: string, environments: string[]): ListableRow {
  return {
    _id: id as Id<"environmentVariables">,
    key,
    environments,
    isSensitive: false,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

function shared(id: string, key: string, environments: string[]): SharedRow {
  return {
    variableId: id as Id<"environmentVariables">,
    key,
    environments,
    description: undefined,
    isSensitive: false,
    version: 2,
    updatedAt: 5,
    vaultRef: `ref-${id}`,
    canReveal: true,
    reach: [A, B],
    reachedProjects: [
      { _id: A, name: "Portal" },
      { _id: B, name: "Crisp" },
    ],
    overriddenHere: false,
    canEdit: true,
    canDelete: true,
  };
}

describe("mergeSharedRows", () => {
  it("puts shared rows first by key and keeps own rows in server order", () => {
    const rows = mergeSharedRows(
      [own("o2", "ZED", ["development"]), own("o1", "ALPHA", ["development"])],
      [
        shared("s2", "TOKEN", ["development"]),
        shared("s1", "API", ["development"]),
      ],
      sharedToListable
    );
    expect(rows.map((row) => row.key)).toEqual([
      "API",
      "TOKEN",
      "ZED",
      "ALPHA",
    ]);
    expect(rows[0].shared?.variableId).toBe("s1");
    expect(rows[2].shared).toBeUndefined();
  });

  it("lets the project's own value win per environment", () => {
    const rows = mergeSharedRows(
      [own("o1", "TOKEN", ["production"])],
      [shared("s1", "TOKEN", ["development", "production"])],
      sharedToListable
    );
    const sharedRow = rows.find((row) => row.shared);
    expect(sharedRow?.environments).toEqual(["development"]);
    const ownRow = rows.find((row) => row._id === "o1");
    expect(ownRow?.overrides?.variableId).toBe("s1");
  });

  it("drops a shared row every environment of which is overridden", () => {
    const rows = mergeSharedRows(
      [own("o1", "TOKEN", ["development", "production"])],
      [shared("s1", "TOKEN", ["production"])],
      sharedToListable
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe("o1");
    expect(rows[0].overrides?.variableId).toBe("s1");
  });

  it("does not mark an own row whose environments do not meet the shared row", () => {
    const rows = mergeSharedRows(
      [own("o1", "TOKEN", ["staging"])],
      [shared("s1", "TOKEN", ["production"])],
      sharedToListable
    );
    expect(rows.find((row) => row._id === "o1")?.overrides).toBeUndefined();
    expect(rows.find((row) => row.shared)?.environments).toEqual([
      "production",
    ]);
  });
});

describe("matchesSharingFilter", () => {
  const sharedRow = { shared: shared("s1", "K", ["development"]) };
  const ownValue = { overrides: shared("s1", "K", ["development"]) };
  const plain = {};

  it("filters to shared rows or own values, or lets everything through", () => {
    expect(
      [sharedRow, ownValue, plain].map((row) =>
        matchesSharingFilter(row, "shared")
      )
    ).toEqual([true, false, false]);
    expect(
      [sharedRow, ownValue, plain].map((row) =>
        matchesSharingFilter(row, "own")
      )
    ).toEqual([false, true, false]);
    expect(
      [sharedRow, ownValue, plain].map((row) => matchesSharingFilter(row, null))
    ).toEqual([true, true, true]);
  });
});

describe("toggleReach", () => {
  it("adds and removes a project", () => {
    expect(toggleReach([A], B, [A, B, C])).toEqual([A, B]);
    expect(toggleReach([A, B], A, [A, B, C])).toEqual([B]);
  });

  it("turns every project into the listed ones minus the one switched off", () => {
    expect(toggleReach("all", B, [A, B, C])).toEqual([A, C]);
  });
});

describe("sameReach", () => {
  it("ignores order and tells all apart from a list", () => {
    expect(sameReach([A, B], [B, A])).toBe(true);
    expect(sameReach([A], [A, B])).toBe(false);
    expect(sameReach("all", [A, B])).toBe(false);
    expect(sameReach("all", "all")).toBe(true);
  });
});

describe("sharedDeleteOptions", () => {
  const row = shared("s1", "K", ["development"]);

  it("offers delete-everywhere only with delete in every project", () => {
    expect(sharedDeleteOptions({ ...row, canDelete: false }, A)).toEqual({
      removeHere: true,
      deleteAll: false,
    });
    expect(sharedDeleteOptions(row, A)).toEqual({
      removeHere: true,
      deleteAll: true,
    });
  });

  it("needs update rights to remove it from one project", () => {
    expect(sharedDeleteOptions({ ...row, canEdit: false }, A).removeHere).toBe(
      false
    );
  });

  it("needs delete rights when this is the last project it reaches", () => {
    const last = {
      ...row,
      canDelete: false,
      reachedProjects: [{ _id: A, name: "Portal" }],
    };
    expect(sharedDeleteOptions(last, A).removeHere).toBe(false);
  });
});
