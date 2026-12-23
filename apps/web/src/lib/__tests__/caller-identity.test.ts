import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CONVEX = join(__dirname, "../../../../../convex");

/** Every publicly callable function's source, keyed by file:name. */
function publicFunctions(): { id: string; source: string }[] {
  return readdirSync(join(CONVEX, "features"), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => {
      const text = readFileSync(join(CONVEX, "features", file), "utf8");
      const pattern =
        /^export const (\w+) = (?:query|mutation|action)\(\{[\s\S]*?^\}\);/gm;
      return [...text.matchAll(pattern)].map((match) => ({
        id: `${file}:${match[1]}`,
        source: match[0],
      }));
    });
}

describe("public Convex functions", () => {
  const functions = publicFunctions();

  it("finds them", () => {
    expect(functions.length).toBeGreaterThan(100);
  });

  // Anyone can call these with any argument, so "who is acting" must come from
  // the session. An old `grantedBy`-style argument may stay for older clients,
  // but nothing may read it.
  it("never read the acting user from an argument", () => {
    const actorArg =
      /args\.(?:requestingUserId|actorId|callerId|(?:created|granted|updated|revoked|deleted|restored|accessed|reviewed|invited)By)\b/;
    expect(
      functions.filter(({ source }) => actorArg.test(source)).map((f) => f.id)
    ).toEqual([]);
  });

  it("never send email to an address the caller chose", () => {
    expect(
      functions.filter((f) => f.id.startsWith("emails/")).map((f) => f.id)
    ).toEqual([]);
  });
});
