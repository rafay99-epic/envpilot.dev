import { describe, it, expect, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { resolveProjectForDocument } from "./autocomplete";
import type { StorageService } from "../utils/storage";

describe("resolveProjectForDocument", () => {
  it("picks the closest linked directory, not the first one", async () => {
    const link = (projectId: string, directoryPath: string) => ({
      projectId,
      defaultEnvironment: "development",
      directories: [{ directoryPath, environments: ["staging"] }],
    });
    const storage = {
      getActiveProjectsMetadata: async () => [
        link("root", "/repo"),
        link("web", "/repo/apps/web"),
      ],
    } as unknown as StorageService;
    const projectFor = async (file: string) =>
      (await resolveProjectForDocument(storage, file))?.project.projectId;

    expect(await projectFor("/repo/apps/web/src/a.ts")).toBe("web");
    expect(await projectFor("/repo/apps/api/a.ts")).toBe("root");
    expect(await projectFor("/elsewhere/a.ts")).toBeUndefined();
  });
});
