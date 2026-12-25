import { api } from "@convex/_generated/api";

import { createWorld, signUp, type World } from "../world";
import { addVariable, expect, test, variableRow } from "./flow";

const projectUrl = (world: World, page = "") =>
  `/dashboard/projects/${world.projectSlug}${page}`;

async function seedVariable(
  world: World,
  key: string,
  environment: string,
  value = "before"
): Promise<void> {
  await world.owner.convex.action(
    api.features.variables.values.createWithValue,
    { projectId: world.projectId, key, value, environments: [environment] }
  );
}

test("add, reveal, edit, delete and restore a variable", async ({ signIn }) => {
  const world = await createWorld();
  const page = await signIn(world.owner);
  await page.goto(projectUrl(world));

  await addVariable(page, { key: "DATABASE_URL", value: "postgres://one" });
  const row = variableRow(page, "DATABASE_URL");
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("postgres://one")).toBeVisible();

  await row.getByTitle("Edit variable").click();
  const drawer = page.getByRole("dialog");
  await drawer.locator("#value").fill("postgres://two");
  await drawer.getByTestId("variable-submit").click();
  await expect(drawer).toBeHidden();
  await page.reload();
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("postgres://two")).toBeVisible();

  await row.getByTitle("Delete variable").click();
  // Deleting asks for the name, so a stray click cannot do it.
  await drawer.getByRole("textbox").fill("DATABASE_URL");
  await drawer.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);

  await page.goto(projectUrl(world, "/trash"));
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Trash is empty")).toBeVisible();
  await page.goto(projectUrl(world));
  await expect(row).toBeVisible();
});

test("a developer works in development and never sees production", async ({
  signIn,
}) => {
  const world = await createWorld();
  await seedVariable(world, "STRIPE_LIVE_KEY", "production");
  const page = await signIn(world.dev);
  await page.goto(projectUrl(world));

  await addVariable(page, { key: "MY_FLAG", value: "on" });
  const row = variableRow(page, "MY_FLAG");
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("on", { exact: true })).toBeVisible();
  await expect(row.getByTitle("Delete variable")).toHaveCount(0);
  await expect(page.getByText("STRIPE_LIVE_KEY")).toHaveCount(0);
});

test("a viewer reads values and gets no buttons that change anything", async ({
  signIn,
}) => {
  const world = await createWorld();
  await seedVariable(world, "API_URL", "production", "https://api.example.com");
  const page = await signIn(world.viewer);
  await page.goto(projectUrl(world));

  const row = variableRow(page, "API_URL");
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("https://api.example.com")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add Variable" })).toHaveCount(
    0
  );
  await expect(row.getByTitle("Edit variable")).toHaveCount(0);
  await expect(row.getByTitle("Delete variable")).toHaveCount(0);
});

test("a production change waits for a second person", async ({ signIn }) => {
  const world = await createWorld();
  await seedVariable(world, "PAYMENT_KEY", "production", "old-key");

  const owner = await signIn(world.owner);
  await owner.goto(projectUrl(world, "/settings?tab=protection"));
  await owner.getByTestId("protection-checkbox-production").check();
  await owner.getByTestId("protection-save").click();
  await expect(owner.getByTestId("protection-save")).toBeDisabled();

  const lead = await signIn(world.lead);
  await lead.goto(projectUrl(world));
  await variableRow(lead, "PAYMENT_KEY").getByTitle("Edit variable").click();
  const drawer = lead.getByRole("dialog");
  await drawer.locator("#value").fill("new-key");
  await expect(drawer.getByTestId("variable-submit")).toHaveText(
    "Propose change"
  );
  await drawer.getByTestId("variable-submit").click();
  await expect(lead.getByText("Sent for approval.")).toBeVisible();

  const openRequest = async (page: typeof lead) => {
    await page.goto("/dashboard/requests");
    await page.getByTestId("requests-surface-changes").click();
    await page
      .getByTestId("change-request-row")
      .filter({ hasText: "PAYMENT_KEY" })
      .click();
  };
  await openRequest(lead);
  await expect(lead.getByTestId("change-approve")).toBeDisabled();

  const pm = await signIn(world.pm);
  await openRequest(pm);
  await pm.getByTestId("change-approve").click();
  await expect(pm.getByRole("dialog")).toBeHidden();

  // The lead's drawer is still open and follows along.
  await expect(lead.getByRole("dialog")).toContainText(/applied/i);
  await expect(lead.getByTestId("change-stale-warning")).toHaveCount(0);

  await pm.goto(projectUrl(world));
  const row = variableRow(pm, "PAYMENT_KEY");
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("new-key")).toBeVisible();
});

test("share one variable with two projects and edit it once", async ({
  signIn,
}) => {
  const world = await createWorld();
  await world.owner.convex.mutation(api.features.projects.mutations.create, {
    organizationId: world.organizationId,
    name: "Mobile app",
    slug: "mobile-app",
  });
  const page = await signIn(world.owner);
  await page.goto(projectUrl(world));

  await page.getByRole("button", { name: "Add Variable" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.locator("#key").fill("SENTRY_DSN");
  await drawer.locator("#value").fill("dsn-one");
  await drawer.getByRole("button", { name: "Mobile app", exact: true }).click();
  await drawer.getByTestId("variable-submit").click();
  const row = variableRow(page, "SENTRY_DSN");
  await expect(row.getByTestId("shared-pill")).toHaveText("2 projects");

  await row.getByTitle("Edit variable").click();
  await drawer.locator("#value").fill("dsn-two");
  await drawer.getByTestId("variable-submit").click();
  await expect(drawer).toBeHidden();

  await page.goto("/dashboard/projects/mobile-app");
  await row.getByTitle("Reveal value").click();
  await expect(row.getByText("dsn-two")).toBeVisible();
});

test("upload a secret file and download it again", async ({ signIn }) => {
  const world = await createWorld();
  const page = await signIn(world.lead);
  await page.goto(projectUrl(world, "/files"));

  await page.getByRole("button", { name: "Add File" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "service-account.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"secret":true}'),
  });
  await expect(page.locator("#secret-file-path")).toHaveValue(
    "service-account.json"
  );
  await page
    .locator("form")
    .getByRole("button", { name: "Upload File" })
    .click();

  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Download service-account.json" })
    .click();
  const stream = await (await download).createReadStream();
  let contents = "";
  for await (const chunk of stream) contents += chunk;
  expect(contents).toBe('{"secret":true}');
});

test("add a shared account and reveal its password", async ({ signIn }) => {
  const world = await createWorld();
  const page = await signIn(world.editor);
  await page.goto(projectUrl(world, "/accounts"));

  await page.getByRole("button", { name: "Add Account" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.locator("#account-name").fill("Figma");
  await drawer.locator("#account-username").fill("design@example.com");
  await drawer.locator("#account-password").fill("correct-horse");
  await drawer.getByRole("button", { name: "Create Account" }).click();
  await expect(drawer).toBeHidden();

  await page.getByTitle("Reveal credentials").click();
  await page.getByTitle("Show password").click();
  await expect(page.getByText("correct-horse")).toBeVisible();
});

test("write a page, publish it and open its public link", async ({
  signIn,
  signedOut,
}) => {
  const world = await createWorld();
  const page = await signIn(world.pm);
  await page.goto(projectUrl(world, "/docs"));
  await page.getByTestId("doc-new").click();
  await page.getByTestId("doc-title-input").fill("How to deploy");
  await page.getByTestId("doc-module-input").fill("Guides");
  await page.getByTestId("doc-type-guide").click();
  await page.getByTestId("doc-create-submit").click();
  await expect(page.getByTestId("doc-review-bar")).toContainText(/draft/i);
  await page.getByTestId("doc-publish").click();
  await page.getByTestId("doc-share").click();
  await page.getByRole("button", { name: /public link/i }).click();
  await page.getByRole("button", { name: /create public link/i }).click();
  const link = await page.locator("input[readonly]").inputValue();

  const visitor = await signedOut();
  await visitor.goto(link);
  await expect(visitor.getByText("How to deploy").first()).toBeVisible();
});

test("create a project", async ({ signIn }) => {
  const world = await createWorld();
  const page = await signIn(world.pm);
  await page.goto("/dashboard/projects/new");
  await page.getByRole("button", { name: /start from scratch/i }).click();
  await page.locator("#name").fill("Billing service");
  await expect(page.locator("#slug")).toHaveValue("billing-service");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL("**/dashboard/projects/billing-service");
  await expect(
    page.getByRole("heading", { name: "Billing service" })
  ).toBeVisible();
});

test("invite a developer", async ({ signIn }) => {
  const world = await createWorld();
  const page = await signIn(world.owner);
  await page.goto(`/organizations/acme-${world.id}/members`);
  await page.getByRole("button", { name: /invite member/i }).click();
  const drawer = page.getByRole("dialog");
  await drawer.locator('input[type="email"]').fill("new@example.com");
  await drawer.locator("select").first().selectOption({ label: "Developer" });
  await drawer.locator("label", { hasText: `Site ${world.id}` }).click();
  await drawer.getByRole("button", { name: /send invitation/i }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText("new@example.com")).toBeVisible();
});

test("accept an invitation and open the project", async ({ signIn }) => {
  const world = await createWorld();
  const newcomer = await signUp("dev", `${world.id}x`);
  // The link only travels by email, so the test asks the backend for it.
  const { token } = await world.owner.convex.mutation(
    api.features.organizations.invitations.create,
    {
      organizationId: world.organizationId,
      email: newcomer.email,
      role: "developer",
      projectIds: [world.projectId],
    }
  );
  const page = await signIn(newcomer);
  await page.goto(`/invitations/${token}`);
  await page.getByRole("button", { name: /accept/i }).click();
  await page.waitForURL(`**/organizations/acme-${world.id}`);
  await page.goto(projectUrl(world));
  await expect(
    page.getByRole("button", { name: "Add Variable" })
  ).toBeVisible();
});
