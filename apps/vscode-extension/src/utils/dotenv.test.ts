import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { expandsDollarSigns, formatEnvValue, toComment } from "./dotenv";
import { splitLocal, wrapLocal } from "./managedFiles";

describe("formatEnvValue", () => {
  it.each([
    "plain",
    "a b",
    "a#b",
    '{"a":"b","c":"d\\n"}',
    "C:\\new\\dir",
    "-----BEGIN\\nabc\\n",
    "-----BEGIN\nabc\n-----END",
    "it's",
    `it's "quoted"`,
    '{\n  "a": "b"\n}',
    "pa$$word$HOME",
  ])("round-trips %j", (value) => {
    expect(parseEnv(`K=${formatEnvValue(value)}\n`).K).toBe(value);
  });

  it.each(['"', "\\", `"'`])(
    "never writes a value's own copy of our section comments as a line (%j)",
    (quote) => {
      const value = `a${quote}\n${wrapLocal("SECRET=token")}`;
      expect(splitLocal(`K=${formatEnvValue(value)}\n`).local).toBeNull();
    }
  );

  it("escapes dollar signs only for tools that expand them", () => {
    expect(formatEnvValue("pa$word")).toBe('"pa$word"');
    expect(formatEnvValue("pa$word", true)).toBe('"pa\\$word"');
  });
});

describe("expandsDollarSigns", () => {
  it("follows the nearest package.json", async () => {
    const root = mkdtempSync(join(tmpdir(), "envpilot-tools-"));
    const write = (dir: string, name: string) => {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(
        join(root, dir, "package.json"),
        JSON.stringify({ dependencies: { [name]: "1" } })
      );
    };
    write("web", "next");
    write("api", "express");
    mkdirSync(join(root, "web/config"));

    expect(await expandsDollarSigns(join(root, "web/config"))).toBe(true);
    expect(await expandsDollarSigns(join(root, "api"))).toBe(false);
    writeFileSync(join(root, "bun.lock"), "");
    expect(await expandsDollarSigns(join(root, "api"))).toBe(true);
  });
});

describe("toComment", () => {
  it("comments out every line and cannot fake a section marker", () => {
    expect(toComment("one\nTWO=2\r\nEnvpilot - End")).toBe(
      "# one\n# TWO=2\n# Envpilot: End\n"
    );
  });
});
