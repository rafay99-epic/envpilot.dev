import { describe, it, expect, vi } from "vitest";

const showWarningMessage = vi.fn(async () => undefined);
vi.mock("vscode", () => ({
  window: { showWarningMessage: () => showWarningMessage() },
  commands: { executeCommand: vi.fn() },
}));
vi.mock("../utils/config", () => ({
  getConvexUrl: () => "https://example.convex.cloud",
  getWorkosClientId: () => "client",
}));

const query = vi.fn();
const action = vi.fn();
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = query;
    action = action;
  },
}));

import { ApiService, assertCompletePull } from "./api";
import type { TokenManager } from "./tokenManager";

const meta = {
  role: "developer",
  unifiedRole: "developer",
  assigned: true,
  grantOnly: false,
  environmentScope: null,
  hasWriteAccess: false,
  scopeRestricted: false,
};

describe("assertCompletePull", () => {
  it("rejects decryption failures and truncated pulls, accepts complete ones", () => {
    expect(() =>
      assertCompletePull({ ...meta, decryptionFailures: ["API_KEY"] })
    ).toThrow(/API_KEY/);
    expect(() => assertCompletePull({ ...meta, truncatedAt: 1000 })).toThrow(
      /1000/
    );
    expect(() =>
      assertCompletePull({ ...meta, decryptionFailures: [] })
    ).not.toThrow();
  });
});

describe("ApiService auth retry", () => {
  it("force-refreshes and retries once when Convex rejects a locally fresh token", async () => {
    const getFreshToken = vi.fn(async (force?: boolean) =>
      force ? "token-2" : "token-1"
    );
    query
      .mockRejectedValueOnce(new Error("Unauthenticated: no identity"))
      .mockResolvedValueOnce([]);
    const api = new ApiService({ getFreshToken } as unknown as TokenManager);

    await expect(api.getVariableRequests("p1", "pending")).resolves.toEqual([]);
    expect(getFreshToken).toHaveBeenLastCalledWith(true);
    expect(showWarningMessage).not.toHaveBeenCalled();
  });
});

describe("ApiService reads", () => {
  const api = () =>
    new ApiService({
      getFreshToken: async () => "token",
    } as unknown as TokenManager);

  it("reads every project assignment in one request", async () => {
    const project = (id: string) => ({
      _id: id,
      name: id,
      slug: id,
      organizationId: "o1",
      userRole: "developer",
    });
    query
      .mockReset()
      .mockResolvedValueOnce(["a", "b", "c"].map(project))
      .mockResolvedValueOnce([
        { projectId: "a", environments: ["development"] },
        { projectId: "b" },
      ]);

    const projects = await api().getProjects();
    expect(query).toHaveBeenCalledTimes(2);
    expect(projects.map((p) => [p.assigned, p.environmentScope])).toEqual([
      [true, ["development"]],
      [true, null],
      [false, null],
    ]);
  });

  it("never keeps decrypted values after a read", async () => {
    action.mockResolvedValue({
      variables: [{ _id: "1", key: "K", value: "s3cret", environments: [] }],
      meta,
    });
    const service = api();
    await service.getVariables("p1", "development");
    await service.getVariables("p1", "development");
    expect(action).toHaveBeenCalledTimes(2);
    expect([...service["responseCache"].values()]).toEqual([]);
  });
});
