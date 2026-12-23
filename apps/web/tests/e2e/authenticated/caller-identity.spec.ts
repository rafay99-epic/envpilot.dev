import { api } from "@convex/_generated/api";
import { expect, test } from "@playwright/test";
import { makeFunctionReference } from "convex/server";

import { anonConvex, authedConvex } from "../convex";
import { hasE2ECredentials, SKIP_REASON } from "../env";
import { getOwnedOrgSlug } from "./support";

// Who is acting comes from the session. These drive the real pages that
// depend on it, then make the same requests with no session at all.

test.skip(!hasE2ECredentials, SKIP_REASON);

test("an owner sees their dashboard numbers, usage and members", async ({
  page,
}) => {
  const slug = await getOwnedOrgSlug(page);

  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/total projects|projects/i).first()).toBeVisible({
    timeout: 20_000,
  });

  await page.goto("/dashboard/usage", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/team members/i).first()).toBeVisible({
    timeout: 20_000,
  });

  // A direct load used to query before the session was attached and fail.
  await page.goto(`/organizations/${slug}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading").first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Failed to load organization")).toHaveCount(0);

  const members = await page.request.get(`/api/organizations/${slug}/members`);
  expect(members.status()).toBe(200);
  const body = (await members.json()) as { members: { role: string }[] };
  expect(body.members.some((member) => member.role === "owner")).toBe(true);
});

test("without a session, organization data is empty", async ({ page }) => {
  const slug = await getOwnedOrgSlug(page);
  const owner = await authedConvex(page.request);
  const organization = await owner.query(
    api.features.organizations.queries.getBySlug,
    { slug }
  );
  if (!organization) throw new Error("the owner could not read their own org");
  const { _id: organizationId } = organization;

  const anon = anonConvex();
  expect(
    await anon.query(api.features.organizations.queries.getBySlug, { slug })
  ).toBeNull();
  expect(
    await anon.query(api.features.dashboard.dashboard.getTeamMembers, {
      organizationId,
    })
  ).toEqual([]);
  expect(
    await anon.query(api.features.billing.tierLimits.getExtendedUsage, {
      organizationId,
    })
  ).toBeNull();
});

test("nobody can write a user row, send mail or choose a share code", async () => {
  const anon = anonConvex();
  const refused = /Could not find public function/;
  await expect(
    anon.mutation(
      makeFunctionReference<"mutation">("features/users/users:_upsert"),
      {
        workosId: "user_attacker",
        email: "admin@example.com",
      }
    )
  ).rejects.toThrow(refused);
  await expect(
    anon.mutation(
      makeFunctionReference<"mutation">("features/sharing/mutations:_storeOtp"),
      {
        token: "t",
        email: "a@example.com",
        otpHash: "chosen",
      }
    )
  ).rejects.toThrow(refused);
  await expect(
    anon.action(
      makeFunctionReference<"action">(
        "features/emails/emails:sendOrgTransferEmail"
      ),
      {
        to: "a@example.com",
        organizationName: "x",
        previousOwnerName: "x",
        orgSlug: "x",
      }
    )
  ).rejects.toThrow(refused);
});
