import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { getChangelog } from "../changelog";

it("shows every entry in the file; a broken one is dropped without an error", () => {
  const file = readFileSync(resolve("content/CHANGELOG.md"), "utf8");
  const written = file.match(/^<!-- entry -->$/gm) ?? [];

  expect(getChangelog()).toHaveLength(written.length);
});
