import { expect, test, type Page } from "@playwright/test";
import { api as convexApi } from "@convex/_generated/api";

import { authedConvex } from "../convex";
import { hasE2ECredentials, SKIP_REASON } from "../env";
import {
  getWorkerProjectSlug,
  resolveOwnedProject,
  trackClientErrors,
} from "./support";

/**
 * The page with every variable of the organization: add one from it, share it
 * with all projects, find it through the filters, edit it for everyone, then
 * delete it. Everything goes through this page, never a project page.
 */

test.skip(!hasE2ECredentials, SKIP_REASON);

const rowFor = (page: Page, key: string) =>
  page.getByTestId("org-variable-row").filter({ hasText: key });

async function openList(page: Page, key: string) {
  await page.goto("/dashboard/variables", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Add Variable" })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel("Search variables").fill(key);
}

async function deleteRow(page: Page, key: string) {
  await rowFor(page, key).first().getByTitle("Delete variable").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill(key);
  const sharedConfirm = dialog.getByTestId("shared-delete-confirm");
  await sharedConfirm
    .or(dialog.getByRole("button", { name: "Delete", exact: true }))
    .first()
    .click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

test.describe("every variable on one page", () => {
  test("add, share with all, filter, edit and delete", async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    const errors = trackClientErrors(page);
    const slug = await getWorkerProjectSlug(page);
    const { organizationId } = await resolveOwnedProject(page, slug);
    const convex = await authedConvex(page.request);
    const projects = (await convex.query(
      convexApi.features.projects.queries.listWithStats,
      { organizationId }
    )) as Array<{ _id: string; slug: string; name: string }>;
    const project = projects.find((candidate) => candidate.slug === slug);
    test.skip(
      !project || projects.length < 2,
      "Sharing needs a second project in this organization."
    );
    if (!project) return;
    const key = `E2E_ALL_VARS_${Date.now()}`;

    await openList(page, key);
    try {
      // ── Add: pick the project, then share with every project ──
      await page.getByRole("button", { name: "Add Variable" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByRole("button", { name: project.name, exact: true })
        .click();
      await dialog.locator("#key").fill(key);
      await dialog.locator("#value").fill("first-value");
      await dialog
        .getByRole("button", { name: "All projects", exact: true })
        .click();
      await dialog.getByTestId("variable-submit").click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });

      const row = rowFor(page, key);
      await expect(row).toHaveCount(1, { timeout: 20_000 });
      await expect(row.getByTestId("shared-pill")).toHaveText("All projects");
      await row.getByTestId("shared-pill").click();
      await expect(row.getByText(/, plus new projects$/)).toContainText(
        project.name
      );

      // ── Filters: a project it reaches keeps it, "One project" drops it ──
      await page
        .getByLabel("Project", { exact: true })
        .selectOption(project._id);
      await expect(row).toHaveCount(1);
      await page.getByLabel("Project", { exact: true }).selectOption("all");
      await page.getByText("One project", { exact: true }).click();
      await expect(row).toHaveCount(0);
      await page.getByText("Shared", { exact: true }).click();
      await expect(row).toHaveCount(1);

      // ── Edit from here changes it for everyone; no per-project switch ──
      await row.getByTitle("Edit variable").click();
      await expect(dialog.getByTestId("variable-submit")).toBeVisible({
        timeout: 15_000,
      });
      await expect(dialog.getByTestId("shared-scope-this")).toHaveCount(0);
      await dialog.locator("#value").fill("second-value");
      await dialog.getByTestId("variable-submit").click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });

      await row.getByTitle("Reveal value").click();
      await expect(row.getByText("second-value")).toBeVisible({
        timeout: 20_000,
      });

      // ── With one project picked, a change can stay in that project ──
      const editOnlyHere = async (change: () => Promise<void>) => {
        await row
          .filter({ has: page.getByTestId("shared-pill") })
          .getByTitle("Edit variable")
          .click();
        await dialog.getByTestId("shared-scope-this").click();
        await change();
        await dialog.getByTestId("variable-submit").click();
        await expect(dialog).toBeHidden({ timeout: 20_000 });
      };
      await page.getByText("All", { exact: true }).click();
      await page
        .getByLabel("Project", { exact: true })
        .selectOption(project._id);
      await editOnlyHere(() => dialog.locator("#value").fill("only-here"));
      await expect(row).toHaveCount(2, { timeout: 20_000 });
      await expect(
        row.getByText(`${project.name} has its own`, { exact: true })
      ).toBeVisible();
      await editOnlyHere(() =>
        dialog.getByRole("button", { name: /^staging$/i }).click()
      );
      await expect(row.getByText("staging", { exact: true })).toHaveCount(1, {
        timeout: 20_000,
      });

      await page.getByLabel("Project", { exact: true }).selectOption("all");
      await deleteRow(page, key);
      await expect(row).toHaveCount(1, { timeout: 20_000 });
      await deleteRow(page, key);
      await expect(row).toHaveCount(0, { timeout: 20_000 });
      expect(errors).toEqual([]);
    } finally {
      await openList(page, key);
      const left = rowFor(page, key).first();
      // The shared row and the project's own one, whichever are left.
      for (let attempt = 0; attempt < 2; attempt++) {
        const stillThere = await left
          .waitFor({ state: "visible", timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        if (!stillThere) break;
        await deleteRow(page, key);
      }
    }
  });
});
