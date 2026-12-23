import { describe, expect, it, vi } from "vitest";
import { pickOrganization } from "../src/commands/projects.js";
import type { Organization } from "../src/types/index.js";

const org = (id: string, slug: string) =>
  ({ _id: id, slug, name: slug }) as Organization;
const acme = org("1", "acme");
const beta = org("2", "beta");

describe("pickOrganization", () => {
  it("takes the only one without asking", async () => {
    const ask = vi.fn();
    expect(await pickOrganization([acme], undefined, ask)).toBe(acme);
    expect(ask).not.toHaveBeenCalled();
  });

  it("matches an id or a slug, and names yours when neither matches", async () => {
    expect(await pickOrganization([acme, beta], "beta", null)).toBe(beta);
    expect(await pickOrganization([acme, beta], "1", null)).toBe(acme);
    await expect(
      pickOrganization([acme, beta], "nope", null)
    ).rejects.toMatchObject({ suggestion: "Yours: acme, beta" });
  });

  it("asks a person, but gives a script the list instead of hanging", async () => {
    expect(
      await pickOrganization([acme, beta], undefined, async () => "2")
    ).toBe(beta);
    await expect(
      pickOrganization([acme, beta], undefined, null)
    ).rejects.toMatchObject({
      suggestion: "Add --organization with one of: acme, beta",
    });
  });
});
