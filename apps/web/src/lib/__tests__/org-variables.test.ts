import { describe, expect, it } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import { visibleReach } from "@convex/lib/projectKind";
import {
  isUsedIn,
  listOrgVariables,
  projectsWithOwnValue,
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

describe("visibleReach", () => {
  const live = [project("api"), project("web"), project("secret-launch")];
  const openable = new Set([project("web")._id]);

  it("never names a project the reader cannot open", () => {
    expect(visibleReach(undefined, live, openable)).toEqual({
      projects: [project("web")],
      hiddenCount: 2,
    });
  });

  it("counts only live projects the row reaches", () => {
    const reach = [project("web")._id, project("api")._id, project("gone")._id];
    expect(visibleReach(reach, live, openable).hiddenCount).toBe(1);
  });
});

it("isUsedIn ignores the holder's own id", () => {
  expect(isUsedIn(shared("A", ["web"]), "holder")).toBe(false);
});
