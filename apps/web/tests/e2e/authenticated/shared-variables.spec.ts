import { expect, test, type Page } from "@playwright/test";
import { api as convexApi } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { authedConvex } from "../convex";
import { hasE2ECredentials, SKIP_REASON } from "../env";
import {
  fixtureError,
  getWorkerProjectSlug,
  resolveOwnedProject,
  variableRow,
} from "./support";

/**
 * Shared variables, driven from the project's variables page: create one
 * value in two projects from the Add drawer, edit it for both, give this
 * project its own value, switch back to the shared value, then remove it
 * from this project only and check the other project still has it.
 *
 * The second project is a per-worker fixture (`E2E Shared Peer <n>`), reused
 * across runs like the worker project. The finally block deletes the key
 * from every project, so reruns start clean.
 */

test.skip(!hasE2ECredentials, SKIP_REASON);

/** Per-worker second project the variable is shared with. */
async function ensurePeerProject(
  page: Page,
  organizationId: Id<"organizations">
): Promise<{ slug: string; name: string } | null> {
  const index = test.info().parallelIndex;
  const peer = {
    slug: `e2e-shared-peer-${index}`,
    name: `E2E Shared Peer ${index}`,
  };
  const convex = await authedConvex(page.request);
  const projects = (await convex.query(
    convexApi.features.projects.queries.listWithStats,
    { organizationId }
  )) as Array<{ slug: string }>;
  if (projects.some((project) => project.slug === peer.slug)) return peer;
  try {
    await convex.mutation(convexApi.features.projects.mutations.create, {
      ...peer,
      organizationId,
      description: "Per-worker Playwright fixture project (auto-created)",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Another test in this worker created it first: fine.
    if (/already exists/i.test(message)) return peer;
    // A tier cap on projects is a missing precondition: the caller skips.
    if (/limit/i.test(message)) return null;
    // Anything else is a real failure, never a silent skip.
    throw fixtureError(`creating the shared peer project failed: ${message}`);
  }
  return peer;
}

async function openProject(page: Page, slug: string) {
  await page.goto(`/dashboard/projects/${slug}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByRole("button", { name: "Add Variable" })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Removes the key from the open project however it appears: a shared row is
 * deleted from every project, an own row is deleted. No-op when absent.
 */
async function deleteEverywhere(page: Page, key: string) {
  // The list loads after the page shell; give a present row time to show.
  await variableRow(page, key)
    .first()
    .waitFor({ state: "visible", timeout: 10_000 })
    .catch(() => {});
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = variableRow(page, key).first();
    const deleteButton = row.getByTitle("Delete variable");
    if (!(await deleteButton.isVisible().catch(() => false))) return;
    const isShared = await row
      .getByTestId("shared-pill")
      .isVisible()
      .catch(() => false);
    await deleteButton.click();
    const dialog = page.getByRole("dialog");
    if (isShared) {
      // Test ids, not labels: the delete-all label is "Delete", "Delete from
      // all N projects" or "Delete from every project" depending on reach.
      await dialog.getByTestId("shared-delete-all").check();
      await dialog.getByRole("textbox").fill(key);
      await dialog.getByTestId("shared-delete-confirm").click();
    } else {
      await dialog.getByRole("textbox").fill(key);
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    }
    await expect(dialog).toBeHidden({ timeout: 15_000 });
  }
}

test.describe("shared variables", () => {
  test("share across two projects, edit, own value, remove here", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const projectSlug = await getWorkerProjectSlug(page);
    const { organizationId } = await resolveOwnedProject(page, projectSlug);
    const peer = await ensurePeerProject(page, organizationId);
    test.skip(!peer, "This org cannot create a second fixture project.");
    if (!peer) return;
    const projectName = `E2E Worker Project ${test.info().parallelIndex}`;
    const key = `E2E_SHARED_${Date.now()}`;

    await openProject(page, projectSlug);

    try {
      // ── Create in two projects from the Add drawer ──
      await page.getByRole("button", { name: "Add Variable" }).click();
      const drawer = page.getByRole("dialog");
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const peerToggle = drawer.getByRole("button", {
        name: peer.name,
        exact: true,
      });
      // The Projects row loads with the picker query; wait for it, since
      // isVisible() does not.
      const offered = await peerToggle
        .waitFor({ state: "visible", timeout: 15_000 })
        .then(() => true)
        .catch(() => false);
      if (!offered || (await peerToggle.isDisabled())) {
        await page.keyboard.press("Escape");
        test.skip(true, "The Projects row does not offer the peer project.");
        return;
      }
      await drawer.locator("#key").fill(key);
      await drawer.locator("#value").fill("shared-one");
      await peerToggle.click();
      await expect(peerToggle).toHaveAttribute("aria-pressed", "true");
      const submit = drawer.getByTestId("variable-submit");
      await expect(submit).toHaveText("Create in 2 projects");
      await submit.click();
      await expect(drawer).toBeHidden({ timeout: 20_000 });

      const row = variableRow(page, key).first();
      await expect(row.getByTestId("shared-pill")).toHaveText("2 projects", {
        timeout: 20_000,
      });

      // ── Edit for all projects ──
      await row.getByTitle("Edit variable").click();
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const scopeAll = drawer.getByTestId("shared-scope-all");
      await expect(scopeAll).toHaveText("All 2 projects");
      await expect(scopeAll).toHaveAttribute("aria-checked", "true");
      await drawer.locator("#value").fill("shared-two");
      await drawer.getByTestId("variable-submit").click();
      await expect(drawer).toBeHidden({ timeout: 20_000 });
      await expect(row.getByText("v2", { exact: true })).toBeVisible({
        timeout: 20_000,
      });

      // ── Edit only this project: it gets its own value ──
      await row.getByTitle("Edit variable").click();
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const scopeThis = drawer.getByTestId("shared-scope-this");
      await expect(scopeThis).toHaveText(`Only ${projectName}`);
      await scopeThis.click();
      await expect(scopeThis).toHaveAttribute("aria-checked", "true");
      await drawer.locator("#value").fill("mine-only");
      await drawer.getByTestId("variable-submit").click();
      await expect(drawer).toBeHidden({ timeout: 20_000 });
      await expect(row.getByText("Own value", { exact: true })).toBeVisible({
        timeout: 20_000,
      });

      // ── Use the shared value again ──
      await row.getByTitle("Use shared value").click();
      const rejoin = page.getByRole("dialog");
      await rejoin.getByTestId("shared-revert-confirm").click();
      await expect(rejoin).toBeHidden({ timeout: 15_000 });
      await expect(row.getByTestId("shared-pill")).toHaveText("2 projects", {
        timeout: 20_000,
      });

      // ── Delete from this project only (the default choice) ──
      await row.getByTitle("Delete variable").click();
      const confirm = page.getByRole("dialog");
      await expect(confirm.getByTestId("shared-remove-here")).toBeChecked();
      const removeHere = confirm.getByTestId("shared-delete-confirm");
      await expect(removeHere).toHaveText(`Remove from ${projectName}`);
      await removeHere.click();
      await expect(confirm).toBeHidden({ timeout: 15_000 });
      await expect(variableRow(page, key)).toHaveCount(0, { timeout: 20_000 });

      // The other project keeps it, now shared by one project.
      await openProject(page, peer.slug);
      await expect(
        variableRow(page, key).first().getByTestId("shared-pill")
      ).toHaveText("1 project", { timeout: 20_000 });
    } finally {
      for (const slug of [projectSlug, peer.slug]) {
        await openProject(page, slug);
        await deleteEverywhere(page, key);
      }
    }
  });
});
