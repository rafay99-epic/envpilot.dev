import { expect, test } from "@playwright/test";

import { hasE2ECredentials, SKIP_REASON } from "../env";
import { trackClientErrors } from "./support";

// Authenticated e2e — the global variables list at /dashboard/variables.
// Renders via a Convex usePaginatedQuery (api.features.variables.queries.listOrgVariablesWithAccessPaginated).
// This spec asserts the list resolves to either real rows or the documented
// empty state (never stuck loading), and that the next page, when there is
// one, shows other rows. Account data varies, so one page is not a failure.

test.skip(!hasE2ECredentials, SKIP_REASON);

test.describe("global variables list — pagination", () => {
  test("renders via the paginated query without errors", async ({ page }) => {
    test.setTimeout(60_000);
    const clientErrors = trackClientErrors(page);

    await page.goto("/dashboard/variables", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "Environment Variables" })
    ).toBeVisible({ timeout: 20_000 });

    // The list must settle on either real rows or the documented empty
    // state — never stay stuck on the loading skeleton.
    const table = page.locator("table");
    const emptyState = page.getByText(
      /No variables yet|No matching variables/i
    );
    await expect(
      table.or(emptyState),
      "variables list should resolve to rows or the empty state, not stay loading"
    ).toBeVisible({ timeout: 20_000 });

    // Long lists are split into pages once every row has loaded.
    const rows = page.getByTestId("org-variable-row");
    const next = page.getByRole("button", { name: "Next page" });
    if (await next.isVisible()) {
      const firstKey = await rows.first().innerText();
      await next.click();
      await expect(rows.first()).not.toHaveText(firstKey);
    }

    expect(
      clientErrors,
      `unexpected client-side errors on the variables page: ${clientErrors.join("\n")}`
    ).toEqual([]);
  });
});
