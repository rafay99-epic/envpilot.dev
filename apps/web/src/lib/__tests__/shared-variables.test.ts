// Shared variables v2: the project-wins resolver rule and the uniqueness
// rule, tested against the backend source (resolved via the @convex alias).
import { describe, expect, it } from "vitest";

import {
  assertNoDuplicatePairs,
  mergeOwnAndShared,
} from "@convex/features/variables/resolve";
import {
  assertUnchangedSince,
  findEnvironmentConflicts,
} from "@convex/features/variables/helpers";
import {
  environmentsLeftForLoser,
  pickSurvivors,
} from "@convex/features/shared/consolidate";
import {
  adoptIntoHolderCore,
  trashOwnCopies,
} from "@convex/features/shared/core";
import { requestReaches } from "@convex/features/changeRequests/authorize";
import {
  clashLines,
  copiesToTrash,
  verdicts,
} from "@convex/features/shared/actions";
import type { Clash, SharePlan } from "@convex/features/shared/queries";
import {
  variableAccessFor,
  type CallerVariableAccess,
} from "@convex/lib/authz";
import type { Doc, Id } from "@convex/_generated/dataModel";

const HOLDER = "holder" as Id<"projects">;
const PROJECT = "projectA" as Id<"projects">;

function row(
  id: string,
  key: string,
  environments: string[],
  extra: Partial<Doc<"environmentVariables">> = {}
): Doc<"environmentVariables"> {
  return {
    _id: id as Id<"environmentVariables">,
    _creationTime: 0,
    key,
    vaultRef: `ref-${id}`,
    environments,
    projectId: PROJECT,
    isSensitive: false,
    createdBy: "user" as Id<"users">,
    lastModifiedBy: "user" as Id<"users">,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

const holder = { holderId: HOLDER, name: "Shared variables" };

describe("mergeOwnAndShared", () => {
  it("returns shared rows untouched when the project has no own value", () => {
    const shared = row("s1", "API_URL", ["development", "production"], {
      projectId: HOLDER,
    });
    const merged = mergeOwnAndShared([], [shared], holder);
    expect(merged).toHaveLength(1);
    expect(merged[0].environments).toEqual(["development", "production"]);
    expect(merged[0].source).toEqual({ kind: "shared", ...holder });
  });

  it("lets the project's own value win, environment by environment", () => {
    const own = row("o1", "API_URL", ["production"]);
    const shared = row("s1", "API_URL", ["development", "production"], {
      projectId: HOLDER,
    });
    const merged = mergeOwnAndShared([own], [shared], holder);

    const ownRow = merged.find((r) => r._id === own._id)!;
    const sharedRow = merged.find((r) => r._id === shared._id)!;
    expect(ownRow.overridesShared).toBe(true);
    expect(sharedRow.environments).toEqual(["development"]);
    expect(() => assertNoDuplicatePairs(merged)).not.toThrow();
  });

  it("drops a shared row entirely when own rows cover all its environments", () => {
    const merged = mergeOwnAndShared(
      [
        row("o1", "API_URL", ["development"]),
        row("o2", "API_URL", ["production"]),
      ],
      [
        row("s1", "API_URL", ["development", "production"], {
          projectId: HOLDER,
        }),
      ],
      holder
    );
    expect(merged.map((r) => r._id)).toEqual(["o1", "o2"]);
    expect(merged.every((r) => r.overridesShared)).toBe(true);
  });

  it("does not flag own rows of other keys or other environments", () => {
    const merged = mergeOwnAndShared(
      [row("o1", "API_URL", ["staging"]), row("o2", "OTHER", ["production"])],
      [row("s1", "API_URL", ["production"], { projectId: HOLDER })],
      holder
    );
    expect(merged.find((r) => r._id === "o1")!.overridesShared).toBeUndefined();
    expect(merged.find((r) => r._id === "o2")!.overridesShared).toBeUndefined();
    expect(merged.find((r) => r._id === "s1")!.environments).toEqual([
      "production",
    ]);
  });

  it("still refuses two shared rows claiming one pair", () => {
    const merged = mergeOwnAndShared(
      [],
      [
        row("s1", "API_URL", ["production"], { projectId: HOLDER }),
        row("s2", "API_URL", ["production"], { projectId: HOLDER }),
      ],
      holder
    );
    expect(() => assertNoDuplicatePairs(merged)).toThrow(/two variables/);
  });
});

/** Just enough of ctx.db for findEnvironmentConflicts' indexed key read. */
function fakeCtx(
  rows: Doc<"environmentVariables">[],
  projects: Record<string, { kind?: "workspace" }>
) {
  return {
    db: {
      get: async (id: string) =>
        projects[id] ? { _id: id, ...projects[id] } : null,
      query: () => ({
        withIndex: (
          _index: string,
          range: (q: {
            eq: (field: string, value: unknown) => unknown;
          }) => unknown
        ) => {
          const wanted: Record<string, unknown> = {};
          const q = {
            eq: (field: string, value: unknown) => {
              wanted[field] = value;
              return q;
            },
          };
          range(q);
          return {
            collect: async () =>
              rows.filter((r) =>
                Object.entries(wanted).every(
                  ([field, value]) =>
                    (r as Record<string, unknown>)[field] === value
                )
              ),
          };
        },
      }),
    },
  } as unknown as Parameters<typeof findEnvironmentConflicts>[0];
}

describe("findEnvironmentConflicts", () => {
  const projects = { [PROJECT]: {}, [HOLDER]: { kind: "workspace" as const } };

  it("does not treat a shared row as a clash for an own write", async () => {
    const ctx = fakeCtx(
      [row("s1", "API_URL", ["production"], { projectId: HOLDER })],
      projects
    );
    await expect(
      findEnvironmentConflicts(ctx, {
        projectId: PROJECT,
        key: "API_URL",
        environments: ["production"],
      })
    ).resolves.toEqual([]);
  });

  it("does not treat an own row as a clash for a shared write", async () => {
    const ctx = fakeCtx([row("o1", "API_URL", ["production"])], projects);
    await expect(
      findEnvironmentConflicts(ctx, {
        projectId: HOLDER,
        key: "API_URL",
        environments: ["production"],
      })
    ).resolves.toEqual([]);
  });

  it("refuses two shared rows with overlapping environments, whatever their reach", async () => {
    const ctx = fakeCtx(
      [
        row("s1", "API_URL", ["staging", "production"], {
          projectId: HOLDER,
          appliesTo: ["projectB" as Id<"projects">],
        }),
      ],
      projects
    );
    await expect(
      findEnvironmentConflicts(ctx, {
        projectId: HOLDER,
        key: "API_URL",
        environments: ["production"],
      })
    ).resolves.toEqual([
      { source: { kind: "shared" }, environments: ["production"] },
    ]);
  });

  it("keeps own rows unique among themselves", async () => {
    const ctx = fakeCtx([row("o1", "API_URL", ["production"])], projects);
    await expect(
      findEnvironmentConflicts(ctx, {
        projectId: PROJECT,
        key: "API_URL",
        environments: ["development", "production"],
      })
    ).resolves.toEqual([
      { source: { kind: "self" }, environments: ["production"] },
    ]);
  });
});

describe("pickSurvivors (consolidation)", () => {
  it("keeps the most recently updated of two clashing rows", () => {
    const older = { ...row("a", "API_URL", ["production"]), updatedAt: 1 };
    const newer = { ...row("b", "API_URL", ["production"]), updatedAt: 2 };
    const disjoint = { ...row("c", "API_URL", ["development"]), updatedAt: 0 };
    expect(pickSurvivors([older, newer, disjoint])).toEqual({
      kept: ["b", "c"],
      losers: ["a"],
    });
  });
});

describe("sharing never compares or replaces a value the caller cannot read", () => {
  const P1 = "p1" as Id<"projects">;
  const P2 = "p2" as Id<"projects">;
  const clash = (
    id: string,
    projectId: Id<"projects">,
    extra: Partial<Clash> = {}
  ): Clash => ({
    projectId,
    name: String(projectId),
    variableId: id as Id<"environmentVariables">,
    environments: ["production"],
    value: { vaultRef: `ref-${id}`, hash: `hash-${id}` },
    canDelete: true,
    updatedAt: 0,
    ...extra,
  });
  const plan = (clashes: Clash[]): SharePlan => ({
    organizationId: "org" as Id<"organizations">,
    projectId: P1,
    key: "API_URL",
    environments: ["production"],
    source: null,
    clashes,
    protectedEnvironments: [],
  });
  // Any vault read would mean a value was compared.
  const noVault = {
    runAction: async () => {
      throw new Error("vault read");
    },
  } as unknown as Parameters<typeof verdicts>[0];

  it("calls an unreadable row different without reading it, and keeps it", async () => {
    const hidden = clash("hidden", P2, { value: null });
    const shared = plan([hidden]);
    const byVariable = await verdicts(noVault, shared, "guess");
    expect(byVariable.get(hidden.variableId)).toBe("different");
    // Even when its project is named for replacement.
    expect(copiesToTrash(shared, byVariable, [P2])).toEqual([]);
  });

  it("replaces a different value only when its project is named", () => {
    const visible = clash("visible", P2);
    const byVariable = new Map([[visible.variableId, "different" as const]]);
    expect(copiesToTrash(plan([visible]), byVariable, [])).toEqual([]);
    expect(copiesToTrash(plan([visible]), byVariable, [P2])).toEqual([
      visible.variableId,
    ]);
  });

  it("merges a same-value copy without being asked, unless the caller cannot delete it", () => {
    const same = clash("same", P2);
    const locked = clash("locked", P1, { canDelete: false });
    const byVariable = new Map([
      [same.variableId, "same" as const],
      [locked.variableId, "same" as const],
    ]);
    expect(copiesToTrash(plan([same, locked]), byVariable, [])).toEqual([
      same.variableId,
    ]);
  });
});

describe("variableAccessFor (preloaded caller, no reads per row)", () => {
  const P1 = "p1" as Id<"projects">;
  const P2 = "p2" as Id<"projects">;
  const row = {
    _id: "v1" as Id<"environmentVariables">,
    environments: ["production"],
  };
  const caller = (
    capabilities: string[],
    assignments: Array<[Id<"projects">, string[] | undefined]>,
    grant?: "read" | "write"
  ): CallerVariableAccess =>
    ({
      profile: {
        capabilities: Object.fromEntries(capabilities.map((c) => [c, true])),
      },
      assignments: new Map(
        assignments.map(([projectId, environments]) => [
          projectId,
          { projectId, environments },
        ])
      ),
      grants: new Map(grant ? [[row._id, { permission: grant }]] : []),
    }) as unknown as CallerVariableAccess;

  it("gives the owner class write everywhere", () => {
    expect(variableAccessFor(caller(["org.manage"], []), row, [P1, P2])).toBe(
      "write"
    );
  });

  it("needs write in every reached project for write, any one for read", () => {
    const writer = caller(
      ["project.variables.update", "access.blanket_read"],
      [[P1, undefined]]
    );
    expect(variableAccessFor(writer, row, [P1])).toBe("write");
    // Not assigned to P2 and no grant: read through P1 only.
    expect(variableAccessFor(writer, row, [P1, P2])).toBe("read");
  });

  it("denies an assigned scoped role outside its environments, grants included", () => {
    const scoped = caller(
      [
        "access.env_scoped",
        "project.variables.update",
        "access.grant_fallback",
      ],
      [[P1, ["development"]]],
      "write"
    );
    expect(variableAccessFor(scoped, row, [P1])).toBeNull();
  });

  it("caps an unassigned grant holder at read", () => {
    expect(variableAccessFor(caller([], [], "write"), row, [P1])).toBe("read");
    expect(variableAccessFor(caller([], []), row, [P1])).toBeNull();
  });
});

describe("clashLines (the preview matches what the write would do)", () => {
  const P2 = "p2" as Id<"projects">;
  const line = (id: string, extra: Partial<Clash> = {}): Clash => ({
    projectId: P2,
    name: "p2",
    variableId: id as Id<"environmentVariables">,
    environments: ["production"],
    value: { vaultRef: `ref-${id}`, hash: null },
    canDelete: true,
    updatedAt: 0,
    ...extra,
  });
  const environments = ["production"];

  it("offers replacing a readable, deletable copy inside the shared environments", () => {
    const clash = line("a");
    expect(
      clashLines(
        { clashes: [clash], environments },
        new Map([[clash.variableId, "different" as const]])
      )
    ).toEqual([
      { projectId: P2, name: "p2", verdict: "different", canReplace: true },
    ]);
  });

  it("does not offer it when the caller cannot delete there or the copy spans more", () => {
    const locked = line("b", { canDelete: false });
    const wider = line("c", { environments: ["staging", "production"] });
    expect(
      clashLines({ clashes: [locked], environments }, new Map())[0].canReplace
    ).toBe(false);
    expect(
      clashLines({ clashes: [wider], environments }, new Map())[0].canReplace
    ).toBe(false);
  });

  it("folds a project's rows into one line: different wins, all must be replaceable", () => {
    const same = line("d");
    const locked = line("e", { canDelete: false });
    expect(
      clashLines(
        { clashes: [same, locked], environments },
        new Map([
          [same.variableId, "same" as const],
          [locked.variableId, "different" as const],
        ])
      )
    ).toEqual([
      { projectId: P2, name: "p2", verdict: "different", canReplace: false },
    ]);
  });
});

describe("environmentsLeftForLoser (consolidation keeps the newest shared)", () => {
  const A = "pa" as Id<"projects">;
  const B = "pb" as Id<"projects">;
  const loser = { key: "API_URL", environments: ["staging", "production"] };

  it("leaves nothing where the winner reaches the same environments", () => {
    const winner = {
      key: "API_URL",
      environments: ["staging", "production"],
      reach: [A],
    };
    expect(environmentsLeftForLoser(loser, A, [winner])).toEqual([]);
    // Elsewhere the loser is still what that project pulled before.
    expect(environmentsLeftForLoser(loser, B, [winner])).toEqual([
      "staging",
      "production",
    ]);
  });

  it("only takes the environments the winner covers, and ignores other keys", () => {
    expect(
      environmentsLeftForLoser(loser, B, [
        { key: "API_URL", environments: ["production"], reach: "all" },
        { key: "OTHER", environments: ["staging"], reach: "all" },
      ])
    ).toEqual(["staging"]);
  });
});

describe("trashOwnCopies on the direct path (never trashes a copy edited since the plan)", () => {
  const ORG = "org" as Id<"organizations">;
  const P = "pa" as Id<"projects">;
  const copy = row("copy", "API_URL", ["production"], {
    projectId: P,
    updatedAt: 2,
  });
  const ctx = {
    db: {
      get: async (id: string) =>
        id === copy._id
          ? copy
          : id === P
            ? { _id: P, name: "Portal", organizationId: ORG }
            : null,
    },
  } as unknown as Parameters<typeof trashOwnCopies>[0];
  const args = {
    ids: [copy._id],
    key: "API_URL",
    actorId: "user" as Id<"users">,
    shared: {
      organizationId: ORG,
      appliesTo: undefined,
      environments: ["production"],
    },
  };

  it("refuses when the copy was written after the clash check", async () => {
    await expect(
      trashOwnCopies(ctx, { ...args, planned: new Map([[copy._id, 1]]) })
    ).rejects.toThrow(/API_URL changed in Portal since you checked/);
  });

  it("refuses a copy the plan never saw", async () => {
    await expect(trashOwnCopies(ctx, args)).rejects.toThrow(
      /changed in Portal since you checked/
    );
  });
});

describe("assertUnchangedSince (an edit opened on an older version)", () => {
  it("lets the write through when the version still matches or none was given", () => {
    expect(() => assertUnchangedSince("API_URL", 3, 3)).not.toThrow();
    expect(() => assertUnchangedSince("API_URL", 3, undefined)).not.toThrow();
  });

  it("refuses when someone else wrote in between", () => {
    expect(() => assertUnchangedSince("API_URL", 4, 3)).toThrow(
      "API_URL was changed by someone else while you were editing. Reopen it to see the latest."
    );
  });
});

describe("requestReaches (what a request on the holder is checked across)", () => {
  const H = "holder" as Id<"projects">;
  const SOURCE = "source" as Id<"projects">;
  const OTHER = "other" as Id<"projects">;

  it("includes the project a share moves the row FROM", () => {
    expect(
      requestReaches({ projectId: SOURCE, appliesTo: undefined }, H, [OTHER])
    ).toEqual([[SOURCE], [OTHER]]);
  });

  it("uses a holder row's own list, plus the proposed one", () => {
    expect(
      requestReaches({ projectId: H, appliesTo: [OTHER] }, H, "all")
    ).toEqual([[OTHER], "all"]);
    expect(
      requestReaches({ projectId: H, appliesTo: undefined }, H, undefined)
    ).toEqual(["all"]);
  });

  it("checks a share that names no reach as every project, as it is applied", () => {
    expect(
      requestReaches({ projectId: SOURCE, appliesTo: undefined }, H, undefined)
    ).toEqual([[SOURCE], "all"]);
  });

  it("falls back to every project when nothing names a reach", () => {
    expect(requestReaches(null, H, undefined)).toEqual(["all"]);
  });
});

describe("adoptIntoHolderCore (making a variable shared) guards the source version", () => {
  const ORG = "org" as Id<"organizations">;
  const H = "holder" as Id<"projects">;
  const P = "pa" as Id<"projects">;
  const USER = "owner" as Id<"users">;
  const source = row("src", "API_URL", ["production"], {
    projectId: P,
    version: 5,
  });

  /** Just enough of ctx.db for the checks that run before any write. */
  function fakeCtx() {
    const writes: string[] = [];
    const docs: Record<string, unknown> = {
      [H]: {
        _id: H,
        organizationId: ORG,
        kind: "workspace",
        slug: "_shared-variables",
        name: "Shared variables",
      },
      [P]: { _id: P, organizationId: ORG, name: "Portal" },
      [source._id]: source,
    };
    const tables: Record<string, Record<string, unknown>[]> = {
      organizationMembers: [
        { organizationId: ORG, userId: USER, role: "owner" },
      ],
      roleRegistry: [],
    };
    const ctx = {
      db: {
        get: async (id: string) => docs[id] ?? null,
        query: (table: string) => ({
          withIndex: (
            _index: string,
            range?: (q: { eq: (f: string, v: unknown) => unknown }) => unknown
          ) => {
            const wanted: Record<string, unknown> = {};
            const q = {
              eq: (field: string, value: unknown) => {
                wanted[field] = value;
                return q;
              },
            };
            range?.(q);
            const rows = (tables[table] ?? []).filter((r) =>
              Object.entries(wanted).every(([f, v]) => r[f] === v)
            );
            return {
              first: async () => rows[0] ?? null,
              collect: async () => rows,
              take: async (n: number) => rows.slice(0, n),
            };
          },
        }),
        patch: async () => void writes.push("patch"),
        insert: async () => {
          writes.push("insert");
          return "new";
        },
      },
    } as unknown as Parameters<typeof adoptIntoHolderCore>[0];
    return { ctx, writes };
  }

  it("refuses a source edited since the drawer opened, before writing anything", async () => {
    const { ctx, writes } = fakeCtx();
    await expect(
      adoptIntoHolderCore(ctx, {
        holderId: H,
        survivorId: source._id,
        duplicateIds: [],
        key: "API_URL",
        reach: [P],
        actorId: USER,
        expectedVersion: 4,
      })
    ).rejects.toThrow(
      "API_URL was changed by someone else while you were editing. Reopen it to see the latest."
    );
    expect(writes).toEqual([]);
  });
});

describe("trashOwnCopies on approval (keeps a copy written after the plan)", () => {
  const ORG = "org" as Id<"organizations">;
  const P = "pa" as Id<"projects">;
  // Written at 3: after the clash check saw it at 2, before filing at 10.
  const copy = row("copy", "API_URL", ["production"], {
    projectId: P,
    updatedAt: 3,
  });

  it("keeps it as that project's own value instead of trashing it", async () => {
    const writes: string[] = [];
    const ctx = {
      db: {
        get: async (id: string) =>
          id === copy._id
            ? copy
            : id === P
              ? { _id: P, name: "Portal", organizationId: ORG }
              : null,
        insert: async (table: string) => {
          writes.push(`insert:${table}`);
          return "log";
        },
        patch: async () => void writes.push("patch"),
      },
      scheduler: { runAfter: async () => "job" },
    } as unknown as Parameters<typeof trashOwnCopies>[0];

    await trashOwnCopies(ctx, {
      ids: [copy._id],
      key: "API_URL",
      actorId: "user" as Id<"users">,
      shared: {
        organizationId: ORG,
        appliesTo: undefined,
        environments: ["production"],
      },
      planned: new Map([[copy._id, 2]]),
      approval: { requestId: "req" as Id<"changeRequests">, filedAt: 10 },
    });
    // Only the audit row saying it was kept; the copy is never patched.
    expect(writes).toEqual(["insert:auditLogs"]);
  });
});
