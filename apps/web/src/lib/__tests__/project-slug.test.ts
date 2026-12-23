import { describe, expect, it } from "vitest";
import { slugFromName } from "@convex/features/projects/mutations";

describe("slugFromName", () => {
  it.each([
    ["My App", "my-app"],
    ["  CLI Demo App!  ", "cli-demo-app"],
    ["!!! app", "app"],
    [`${"!".repeat(60)}app`, "app"],
    ["!!!", ""],
  ])("%s becomes %s", (name, slug) => {
    expect(slugFromName(name)).toBe(slug);
  });

  it("stays within 50 characters and never ends in a hyphen", () => {
    const slug = slugFromName(`${"a".repeat(49)} bbb`);
    expect(slug).toBe("a".repeat(49));
  });
});
