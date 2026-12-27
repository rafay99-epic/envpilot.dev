import { expect, it } from "vitest";
import { maskValue } from "../src/lib/ui.js";

it("shows no part of a value, only its length", () => {
  expect(maskValue("sk_live_abcdef")).toBe("•••• (14 chars)");
  expect(maskValue("no")).toBe("•••• (2 chars)");
  expect(maskValue("")).toBe("(empty)");
});
