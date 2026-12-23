import { describe, expect, it } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import {
  projectsShowingRow,
  type CallerVariableAccess,
} from "@convex/lib/authz";
import { SEEDED_CUSTOM_PROFILES } from "@convex/lib/roleProfiles";
import {
  isUsedIn,
  listOrgVariables,
  ownOverlapsIn,
  projectsWithOwnValue,
  rowRights,
  type OrgVariable,
  type OrgVariableFilters,
} from "../org-variables";

const project = (name: string) => ({ _id: name as Id<"projects">, name });

function own(
  key: string,
  projectName: string,
  environments = ["development"],
  tagIds?: string[]
): OrgVariable {
  return {
    _id: `${projectName}:${key}`,
    key,
    environments,
    tagIds,
    projectId: projectName,
    projectName,
  } as unknown as OrgVariable;
}

function shared(
  key: string,
  names: string[],
  environments = ["development"]
): OrgVariable {
  return {
    _id: `shared:${key}`,
    key,
    environments,
    projectId: "holder",
    projectName: "Hidden holder",
    shared: {
      everyProject: false,
      projects: names.map(project),
      hiddenCount: 0,
      viaProjectId: names[0],
    },
  } as unknown as OrgVariable;
}

const ALL: OrgVariableFilters = {
  search: "",
  projectId: "all",
  environment: "all",
  tagIds: [],
  sharing: "all",
};
const ids = (
  rows: OrgVariable[],
  filters: Partial<OrgVariableFilters>,
  tagNames = new Map<string, string>()
) => listOrgVariables(rows, { ...ALL, ...filters }, tagNames).map((r) => r._id);

describe("listOrgVariables", () => {
  const rows = [
    own("TOKEN", "web"),
    own("API", "api", ["production"], ["t1"]),
    shared("TOKEN", ["api", "web"]),
    own("TOKEN", "api"),
  ];

  it("sorts by key, shared before own, then by project", () => {
    expect(ids(rows, {})).toEqual([
      "api:API",
      "shared:TOKEN",
      "api:TOKEN",
      "web:TOKEN",
    ]);
  });

  it("keeps what a project really reads, shared rows included", () => {
    expect(ids(rows, { projectId: "web" })).toEqual([
      "shared:TOKEN",
      "web:TOKEN",
    ]);
  });

  it("splits shared rows from the ones in a single project", () => {
    expect(ids(rows, { sharing: "shared" })).toEqual(["shared:TOKEN"]);
    expect(ids(rows, { sharing: "single" })).not.toContain("shared:TOKEN");
  });

  it("filters by environment and by tag", () => {
    expect(ids(rows, { environment: "production" })).toEqual(["api:API"]);
    expect(ids(rows, { tagIds: ["t1"] })).toEqual(["api:API"]);
  });

  it("searches keys, projects and tags, never the hidden holder", () => {
    expect(ids(rows, { search: " WEB " })).toEqual([
      "shared:TOKEN",
      "web:TOKEN",
    ]);
    expect(
      ids(rows, { search: "billing" }, new Map([["t1", "Billing"]]))
    ).toEqual(["api:API"]);
    expect(ids(rows, { search: "holder" })).toEqual([]);
  });
});

describe("projectsWithOwnValue", () => {
  it("names the reached projects whose own value wins somewhere", () => {
    const row = shared("TOKEN", ["api", "web"]);
    const found = projectsWithOwnValue([
      row,
      own("TOKEN", "web"),
      own("TOKEN", "api", ["production"]),
      own("TOKEN", "docs"),
      own("OTHER", "api"),
    ]);
    expect([...found]).toEqual([[row._id, ["web"]]]);
  });
});

it("an own value in another environment is not this environment's", () => {
  const rows = [
    shared("TOKEN", ["web"], ["development", "production"]),
    own("TOKEN", "web", ["development"]),
  ];
  expect(projectsWithOwnValue(rows, "development").size).toBe(1);
  expect(projectsWithOwnValue(rows, "production").size).toBe(0);
});

describe("rowRights", () => {
  const developer = { canCreate: false, canUpdate: false, canDelete: false };
  const lead = { canCreate: true, canUpdate: true, canDelete: true };
  const at = (row: OrgVariable, permission: OrgVariable["permission"]) => ({
    ...row,
    permission,
  });

  it("a write grant edits one project's variable, never a shared one", () => {
    expect(rowRights(at(own("A", "web"), "write"), developer)).toEqual({
      canEdit: true,
      canDelete: false,
    });
    expect(rowRights(at(shared("A", ["web"]), "write"), developer)).toEqual({
      canEdit: false,
      canDelete: false,
    });
  });

  it("a shared row needs write in every project it reaches", () => {
    expect(rowRights(at(shared("A", ["web"]), "write"), lead).canEdit).toBe(
      true
    );
    expect(rowRights(at(shared("A", ["web"]), "read"), lead)).toEqual({
      canEdit: false,
      canDelete: false,
    });
  });

  it("with one project picked, a lead of only that one can still edit there", () => {
    const row = at(shared("A", ["web", "api"]), "read");
    const rows = [own("A", "web"), own("A", "web", ["production"])];
    const overlaps = ownOverlapsIn(rows, row, "web");
    expect(overlaps).toEqual([["development"]]);
    expect(rowRights(row, lead, overlaps).canEdit).toBe(true);
    expect(rowRights(row, lead, []).canEdit).toBe(true);
    expect(rowRights(row, developer, []).canEdit).toBe(false);
    // Split over two own rows: those are edited directly.
    expect(rowRights(row, lead, [["a"], ["b"]]).canEdit).toBe(false);
    // Its only project: there is no "only here" to offer.
    const single = at(shared("A", ["web"]), "read");
    expect(rowRights(single, lead, []).canEdit).toBe(false);
  });

  it("managing permissions alone does not allow an edit", () => {
    expect(rowRights(at(own("A", "web"), "admin"), developer).canEdit).toBe(
      false
    );
  });
});

describe("projectsShowingRow", () => {
  const caller = (environments: Record<string, string[]>) =>
    ({
      profile: SEEDED_CUSTOM_PROFILES.editor,
      assignments: new Map(
        Object.entries(environments).map(([id, scope]) => [
          id,
          { environments: scope },
        ])
      ),
      grants: new Map(),
    }) as unknown as CallerVariableAccess;
  const staging = {
    ...shared("TOKEN", ["web", "api"], ["staging"]),
    appliesTo: undefined,
  };

  it("leaves out a project whose environments hide the row", () => {
    const editor = caller({ web: ["development"], api: ["staging"] });
    const found = projectsShowingRow(editor, staging, [
      project("web"),
      project("api"),
    ]);
    expect(found).toEqual([project("api")]);
  });

  it("leaves out a project the row does not reach", () => {
    const row = { ...staging, appliesTo: [project("web")._id] };
    const editor = caller({ web: ["staging"], api: ["staging"] });
    expect(
      projectsShowingRow(editor, row, [project("web"), project("api")])
    ).toEqual([project("web")]);
  });
});

it("isUsedIn ignores the holder's own id", () => {
  expect(isUsedIn(shared("A", ["web"]), "holder")).toBe(false);
});
