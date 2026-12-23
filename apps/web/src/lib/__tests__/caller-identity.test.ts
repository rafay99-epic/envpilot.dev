import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CONVEX = join(__dirname, "../../../../../convex");

/** Argument names that say who is acting, as opposed to who is acted on. */
const ACTOR =
  /^(?:requestingUserId|actorId|callerId|(?:created|granted|updated|revoked|deleted|restored|accessed|reviewed|requested|invited|modified)By)$/;

/** The text of an `args` object, with shared constants spread in. */
function argsText(source: string, file: string): string {
  const own = /^  args: (?:(\w+),$|\{(.*)\},$|\{\n([\s\S]*?)^  \},$)/m.exec(
    source
  );
  if (!own) return "";
  const constant = (name: string) =>
    new RegExp(`const ${name} = \\{([\\s\\S]*?)^\\}`, "m").exec(file)?.[1] ??
    "";
  const text = own[1] ? constant(own[1]) : (own[2] ?? own[3] ?? "");
  return text.replace(/\.\.\.(\w+)/g, (_, name: string) => constant(name));
}

/** Every publicly callable function, with the argument names it declares. */
function publicFunctions(): {
  id: string;
  source: string;
  declared: string[];
}[] {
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
        declared: [
          ...argsText(match[0], text).matchAll(/(?:^|[{,])\s*(\w+): v\./gm),
        ].map(([, name]) => name),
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
  // but nothing may read it: not directly, and not by handing all of `args` to
  // a helper without putting the session's user over it.
  it("never use an acting user from the arguments", () => {
    const unsafe = functions.flatMap(({ id, source, declared }) =>
      declared
        .filter((name) => ACTOR.test(name))
        .filter((name) => {
          const body = source.slice(source.indexOf("handler:"));
          const passesAllArgs = /[(,]\s*args\s*[,)]/.test(
            body.replace(
              /\(ctx, args\)(?=[:\s]*(?:Promise<[\s\S]*?>)?\s*=>)/,
              ""
            )
          );
          const spreads = [...body.matchAll(/\.\.\.args\b([^}]*)\}/g)];
          return (
            new RegExp(`args\\.${name}\\b`).test(body) ||
            passesAllArgs ||
            spreads.some(
              ([, after]) => !new RegExp(`\\b${name}\\b`).test(after)
            )
          );
        })
        .map((name) => `${id} ${name}`)
    );
    expect(unsafe).toEqual([]);
  });

  it("sees the arguments that must be ignored", () => {
    const seen = functions.flatMap(({ declared }) =>
      declared.filter((name) => ACTOR.test(name))
    );
    expect(new Set(seen)).toEqual(
      new Set([
        "accessedBy",
        "createdBy",
        "deletedBy",
        "grantedBy",
        "requestingUserId",
        "restoredBy",
        "revokedBy",
        "updatedBy",
      ])
    );
  });

  it("never send email to an address the caller chose", () => {
    expect(
      functions.filter((f) => f.id.startsWith("emails/")).map((f) => f.id)
    ).toEqual([]);
  });
});
