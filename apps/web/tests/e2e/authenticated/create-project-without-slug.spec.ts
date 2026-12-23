import { api } from "@convex/_generated/api";
import { expect, test } from "@playwright/test";

import { authedConvex } from "../convex";
import { hasE2ECredentials, SKIP_REASON } from "../env";

// The CLI and MCP create projects by name alone; the backend makes the slug.
// This makes the call they make, then checks the dashboard has the project.

test.skip(!hasE2ECredentials, SKIP_REASON);

test("a project created by name alone opens in the dashboard", async ({
  page,
}) => {
  const convex = await authedConvex(page.request);
  const organizations = await convex.query(
    api.features.organizations.queries.listForUser,
    {}
  );
  const owned = organizations.find((org) => org?.role === "owner");
  test.skip(!owned, "the test user owns no organization");
  if (!owned) return;

  const stamp = Date.now();
  const name = `E2E From CLI ${stamp}!`;
  const create = () =>
    convex.mutation(api.features.projects.mutations.create, {
      name,
      organizationId: owned._id,
    });
  const projectId = await create();
  try {
    await page.goto(`/dashboard/projects/e2e-from-cli-${stamp}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByRole("heading", { name })).toBeVisible({
      timeout: 20_000,
    });
    await expect(create()).rejects.toThrow(/already exists/);
  } finally {
    await convex.mutation(api.features.projects.mutations.remove, {
      projectId,
    });
  }
});
