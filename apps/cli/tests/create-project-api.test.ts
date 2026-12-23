import { expect, it, vi } from "vitest";

const { mutation, query } = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL ??= "http://127.0.0.1:1";
  return { mutation: vi.fn(), query: vi.fn() };
});
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    mutation = mutation;
    query = query;
  },
}));
vi.mock("../src/lib/config.js", async (original) => ({
  ...(await original<object>()),
  getActiveAccount: () => ({
    id: "a",
    user: { id: "a", email: "a@example.com" },
    accessToken: "access",
    refreshToken: "refresh",
  }),
}));
vi.mock("../src/lib/jwt.js", () => ({ isTokenExpiring: () => false }));

import { createAPIClient } from "../src/lib/api.js";

it("returns the created project even when reading it back fails", async () => {
  mutation.mockResolvedValue("project-id");
  query.mockRejectedValue(new Error("offline"));
  await expect(
    createAPIClient().createProject({ organizationId: "org", name: " My App " })
  ).resolves.toMatchObject({ _id: "project-id", name: "My App" });
});
