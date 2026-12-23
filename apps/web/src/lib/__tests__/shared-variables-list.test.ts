// The web's half of shared variables: merging the rows that reach a project
// into its own list, and turning the Projects toggles into a reach.
import { describe, expect, it } from "vitest";

import type { Id } from "@convex/_generated/dataModel";
import {
  addedProjects,
  canEditOnlyHere,
  expectedVersionFor,
  expectOwnAbsentFor,
  hasSplitOwnValues,
  hiddenReachCount,
  matchesSharingFilter,
  mergeSharedRows,
  nextOpenedVersions,
  otherSharingProjects,
  pickedReach,
  reachConflictNote,
  ownValueEnvironments,
  revertOutcome,
  reachesOnlyOne,
  rotationChange,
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

function shared(
  id: string,
  key: string,
  environments: string[],
  overriddenEnvironments: string[] = []
): SharedRow {
  return {
    variableId: id as Id<"environmentVariables">,
    key,
    environments,
    description: undefined,
    isSensitive: false,
    version: 2,
    createdAt: 1,
    updatedAt: 5,
    rotationFrequencyDays: null,
    tagIds: undefined,
    vaultRef: `ref-${id}`,
    canReveal: true,
    reach: [A, B],
    reachedProjects: [
      { _id: A, name: "Portal" },
      { _id: B, name: "Crisp" },
    ],
    overriddenHere: overriddenEnvironments.length > 0,
    overriddenEnvironments,
    ownVersion: null,
    canRevert: true,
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
      [shared("s1", "TOKEN", ["development", "production"], ["production"])],
      sharedToListable
    );
    const sharedRow = rows.find((row) => row.shared);
    expect(sharedRow?.environments).toEqual(["development"]);
    const ownRow = rows.find((row) => row._id === "o1");
    expect(ownRow?.overrides?.map((r) => r.variableId)).toEqual(["s1"]);
  });

  it("drops a shared row every environment of which is overridden", () => {
    const rows = mergeSharedRows(
      [own("o1", "TOKEN", ["development", "production"])],
      [shared("s1", "TOKEN", ["production"], ["production"])],
      sharedToListable
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe("o1");
    expect(rows[0].overrides?.map((r) => r.variableId)).toEqual(["s1"]);
  });

  it("narrows by the server's list even when the own row is not loaded", () => {
    const rows = mergeSharedRows(
      [],
      [shared("s1", "TOKEN", ["development", "production"], ["production"])],
      sharedToListable
    );
    expect(rows[0].environments).toEqual(["development"]);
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
  const ownValue = { overrides: [shared("s1", "K", ["development"])] };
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

  it("never empties the reach, and turns All off with one project", () => {
    expect(toggleReach("all", A, [A])).toEqual([A]);
    expect(toggleReach([A], A, [A, B])).toEqual([A]);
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

  it("offers only delete when this is the last project it reaches", () => {
    const last = {
      ...row,
      reachedProjects: [{ _id: A, name: "Portal" }],
    };
    expect(sharedDeleteOptions(last, A)).toEqual({
      removeHere: false,
      deleteAll: true,
    });
  });
});

describe("mergeSharedRows with several shared rows for one key", () => {
  it("lists every shared row an own value shadows, and its own environments", () => {
    const rows = mergeSharedRows(
      [own("o1", "TOKEN", ["development", "production"])],
      [
        shared("s1", "TOKEN", ["development", "staging"], ["development"]),
        shared("s2", "TOKEN", ["production"], ["production"]),
      ],
      sharedToListable
    );
    const ownRow = rows.find((row) => row._id === "o1");
    expect(ownRow?.overrides?.map((r) => r.variableId)).toEqual(["s1", "s2"]);
    const sharedRow = rows.find((row) => row.shared?.variableId === "s1");
    expect(sharedRow?.environments).toEqual(["staging"]);
    expect(sharedRow?.ownOverlaps).toEqual([["development", "production"]]);
  });
});

describe("ownValueEnvironments", () => {
  const sharedEnvs = { environments: ["development", "production"] };

  it("keeps the own row's environments outside the shared row", () => {
    expect(
      ownValueEnvironments(
        ["development", "production"],
        { ...sharedEnvs, overriddenHere: true },
        [["production", "staging"]]
      )
    ).toEqual(["development", "production", "staging"]);
  });

  it("is just the picked ones when there is no own row", () => {
    expect(
      ownValueEnvironments(
        ["development"],
        { ...sharedEnvs, overriddenHere: false },
        []
      )
    ).toEqual(["development"]);
  });

  it("leaves an own row off the loaded page to the server", () => {
    const row = { ...sharedEnvs, overriddenHere: true };
    expect(
      ownValueEnvironments(["development", "production"], row, [])
    ).toBeUndefined();
    expect(ownValueEnvironments(["development"], row, [])).toBeUndefined();
  });
});

describe("revertOutcome", () => {
  it("deletes an own row every environment of which is shared", () => {
    expect(
      revertOutcome(["production"], [{ environments: ["production"] }])
    ).toEqual({ kind: "delete" });
  });

  it("narrows an own row that also covers unshared environments", () => {
    expect(
      revertOutcome(
        ["development", "staging", "production"],
        [{ environments: ["development"] }, { environments: ["production"] }]
      )
    ).toEqual({ kind: "update", environments: ["staging"] });
  });
});

describe("otherSharingProjects", () => {
  it("counts each other project once across every shadowed row", () => {
    const first = shared("s1", "K", ["development"]);
    const second = {
      ...shared("s2", "K", ["production"]),
      reachedProjects: [
        { _id: A, name: "Portal" },
        { _id: C, name: "Virtual" },
      ],
    };
    expect(otherSharingProjects([first, second], A)).toBe(2);
    expect(otherSharingProjects([first], A)).toBe(1);
  });
});

describe("rotationChange", () => {
  it("leaves an unchanged schedule out of the edit", () => {
    expect(rotationChange(null, undefined)).toBeUndefined();
    expect(rotationChange(null, 0)).toBeUndefined();
    expect(rotationChange(90, 90)).toBeUndefined();
  });

  it("sets a new schedule and clears a turned-off one", () => {
    expect(rotationChange(null, 30)).toBe(30);
    expect(rotationChange(90, 30)).toBe(30);
    expect(rotationChange(90, 0)).toBeNull();
  });
});

describe("canEditOnlyHere", () => {
  const rights = { canCreate: true, canUpdate: false };

  it("needs update when this project already has its own value", () => {
    expect(
      canEditOnlyHere(
        { overriddenHere: false, ownVersion: null },
        [["production"]],
        rights
      )
    ).toBe(false);
    expect(
      canEditOnlyHere({ overriddenHere: false, ownVersion: null }, [], rights)
    ).toBe(true);
  });

  it("trusts the server flag when the own row is not loaded", () => {
    expect(
      canEditOnlyHere({ overriddenHere: true, ownVersion: 3 }, [], rights)
    ).toBe(false);
    expect(
      canEditOnlyHere({ overriddenHere: true, ownVersion: 3 }, undefined, {
        canCreate: false,
        canUpdate: true,
      })
    ).toBe(true);
  });

  it("is closed when the key is split over several own rows", () => {
    const both = { canCreate: true, canUpdate: true };
    expect(
      canEditOnlyHere(
        { overriddenHere: false, ownVersion: null },
        [["production"], ["staging"]],
        both
      )
    ).toBe(false);
    expect(
      canEditOnlyHere({ overriddenHere: true, ownVersion: null }, [], both)
    ).toBe(false);
  });

  it("needs create when it has none", () => {
    expect(
      canEditOnlyHere({ overriddenHere: false, ownVersion: null }, undefined, {
        canCreate: false,
        canUpdate: true,
      })
    ).toBe(false);
  });
});

describe("sharedToListable", () => {
  it("carries the shared row's tags so the tag filter sees them", () => {
    const row = {
      ...shared("s1", "K", ["development"]),
      tagIds: ["tag1" as Id<"variableTags">],
    };
    expect(sharedToListable(row, ["development"]).tagIds).toEqual(["tag1"]);
  });
});

describe("addedProjects", () => {
  it("lists the projects a reach change adds", () => {
    expect(addedProjects([A], [A, B, C], [A, B, C])).toEqual([B, C]);
    expect(addedProjects([A, B], "all", [A, B, C])).toEqual([C]);
  });

  it("adds nothing when the row already reached every project", () => {
    expect(addedProjects("all", [A], [A, B])).toEqual([]);
  });
});

describe("pickedReach", () => {
  it("follows the live row until the user picks", () => {
    expect(pickedReach([A], [A, B], null)).toEqual({
      reach: [A, B],
      edited: false,
      conflict: false,
    });
  });

  it("marks a pick that differs from what the drawer opened with", () => {
    expect(pickedReach([A], [A], [A, C])).toEqual({
      reach: [A, C],
      edited: true,
      conflict: false,
    });
  });

  it("refuses a pick when the live row moved since opening", () => {
    expect(pickedReach([A], [A, B], [A, C]).conflict).toBe(true);
  });

  it("lets a pick through that already equals the moved live row", () => {
    expect(pickedReach([A], [A, B], [A, B]).conflict).toBe(false);
  });

  it("is no edit when the pick equals the opening reach", () => {
    expect(pickedReach([A], [A, B], [A]).edited).toBe(false);
  });
});

describe("reachesOnlyOne", () => {
  it("is true for a shared row left with one project", () => {
    const row = shared("s1", "K", ["development"]);
    expect(reachesOnlyOne(row)).toBe(false);
    expect(
      reachesOnlyOne({
        ...row,
        reach: [A],
        reachedProjects: [{ _id: A, name: "Portal" }],
      })
    ).toBe(true);
  });

  it("is false for an all-projects row in a one-project org", () => {
    const row = shared("s1", "K", ["development"]);
    expect(
      reachesOnlyOne({
        ...row,
        reach: "all",
        reachedProjects: [{ _id: A, name: "Portal" }],
      })
    ).toBe(false);
  });
});

describe("a reach that moves while the drawer is open", () => {
  it("refuses the user's pick with the reopen note", () => {
    // Opened on [A, B]; someone else adds C; the user drops B.
    const opened = [A, B];
    const liveAfter = [A, B, C];
    const state = pickedReach(opened, liveAfter, [A]);
    expect(state.conflict).toBe(true);
    expect(reachConflictNote("API_KEY")).toBe(
      "The projects for API_KEY changed while you were editing. Reopen to see the current list."
    );
  });

  it("shows the new reach when the user has not touched Projects", () => {
    expect(pickedReach([A, B], [A, B, C], null)).toEqual({
      reach: [A, B, C],
      edited: false,
      conflict: false,
    });
  });
});

describe("the edit drawer's opened versions", () => {
  const row = (version: number, ownVersion: number | null) => ({
    variableId: "s1" as Id<"environmentVariables">,
    version,
    ownVersion,
  });

  it("keeps the versions while the same row stays open", () => {
    const opened = nextOpenedVersions(null, row(3, 7));
    expect(nextOpenedVersions(opened, row(4, 8))).toBe(opened);
    expect(expectedVersionFor(opened, "all")).toBe(3);
    expect(expectedVersionFor(opened, "this")).toBe(7);
  });

  it("captures the new version after a close and reopen", () => {
    const opened = nextOpenedVersions(null, row(3, null));
    const closed = nextOpenedVersions(opened, null);
    expect(closed).toBeNull();
    const reopened = nextOpenedVersions(closed, row(4, null));
    expect(expectedVersionFor(reopened, "all")).toBe(4);
    expect(expectedVersionFor(reopened, "this")).toBeUndefined();
  });
});

describe("expectOwnAbsentFor (Only this project opened with no own row)", () => {
  const opened = (ownVersion: number | null) => ({
    id: "s1",
    version: 2,
    ownVersion,
  });

  it("asks the server to find no own row when none was open", () => {
    expect(expectOwnAbsentFor(opened(null), "this")).toBe(true);
  });

  it("sends nothing for an existing own row, every project, or no drawer", () => {
    expect(expectOwnAbsentFor(opened(7), "this")).toBeUndefined();
    expect(expectOwnAbsentFor(opened(null), "all")).toBeUndefined();
    expect(expectOwnAbsentFor(null, "this")).toBeUndefined();
  });
});

describe("matchesSharingFilter for every row kind", () => {
  const everyProject = {
    shared: { ...shared("s1", "K", ["development"]), reach: "all" as const },
  };
  const ownValue = { overrides: [shared("s2", "K", ["production"])] };
  const plain = {};

  it("Shared lists an all-projects row and nothing else", () => {
    expect(matchesSharingFilter(everyProject, "shared")).toBe(true);
    expect(matchesSharingFilter(ownValue, "shared")).toBe(false);
    expect(matchesSharingFilter(plain, "shared")).toBe(false);
  });

  it("Own value lists the own-value row and nothing else", () => {
    expect(matchesSharingFilter(everyProject, "own")).toBe(false);
    expect(matchesSharingFilter(ownValue, "own")).toBe(true);
    expect(matchesSharingFilter(plain, "own")).toBe(false);
  });

  it("no filter lists every kind", () => {
    for (const row of [everyProject, ownValue, plain]) {
      expect(matchesSharingFilter(row, null)).toBe(true);
    }
  });
});

describe("the Own value filter with an environment selected", () => {
  const ownValue = {
    environments: ["development", "production"],
    overrides: [shared("s1", "K", ["production"])],
  };

  it("counts the row only where it takes over a shared value", () => {
    expect(matchesSharingFilter(ownValue, "own", "production")).toBe(true);
    expect(matchesSharingFilter(ownValue, "own", "development")).toBe(false);
    expect(matchesSharingFilter(ownValue, "own", "all")).toBe(true);
  });
});

describe("a null ownVersion", () => {
  it("with no own row needs no guard and allows Only this project", () => {
    const row = { overriddenHere: false, ownVersion: null };
    expect(hasSplitOwnValues(row, [])).toBe(false);
    expect(
      expectedVersionFor({ id: "s1", version: 2, ownVersion: null }, "this")
    ).toBeUndefined();
  });

  it("with several own rows refuses Only this project", () => {
    expect(
      hasSplitOwnValues({ overriddenHere: true, ownVersion: null }, [])
    ).toBe(true);
    expect(
      hasSplitOwnValues({ overriddenHere: true, ownVersion: 4 }, [
        ["development"],
        ["production"],
      ])
    ).toBe(true);
    expect(
      hasSplitOwnValues({ overriddenHere: true, ownVersion: 4 }, [
        ["development"],
      ])
    ).toBe(false);
  });
});

describe("hiddenReachCount", () => {
  it("counts reach ids the project list does not show", () => {
    expect(hiddenReachCount([A, B, C], [A])).toBe(2);
    expect(hiddenReachCount([A], [A, B])).toBe(0);
    expect(hiddenReachCount("all", [A])).toBe(0);
  });

  it("counts a duplicated hidden id once", () => {
    expect(hiddenReachCount([A, B, B, C, C], [A])).toBe(2);
  });

  it("toggling a listed project keeps the hidden ones", () => {
    expect(toggleReach([A, C], A, [A, B])).toEqual([C]);
  });
});
