import { describe, expect, it } from "vitest";

import {
  appendToBody,
  pageOf,
  parseCursor,
  parseSections,
  replaceSection,
} from "@convex/features/docs/sections";

const doc = [
  "# Orders API",
  "",
  "Intro text.",
  "",
  "## Create",
  "",
  "POST /orders",
  "",
  "```md",
  "## not a heading",
  "```",
  "",
  "## Errors",
  "",
  "409 on duplicate.",
  "",
  "## Create",
  "",
  "Second create section.",
].join("\n");

describe("parseSections", () => {
  it("ignores headings inside code fences and dedupes ids", () => {
    const sections = parseSections(doc);
    expect(sections.map((s) => s.id)).toEqual([
      "orders-api",
      "create",
      "errors",
      "create-2",
    ]);
  });

  it("ends a section at the next heading of the same or higher level", () => {
    const [top, create] = parseSections(doc);
    expect(top?.end).toBe(doc.length);
    expect(doc.slice(create?.start, create?.end)).toContain("## not a heading");
    expect(doc.slice(create?.start, create?.end)).not.toContain("## Errors");
  });
});

describe("pageOf", () => {
  it("returns the whole text when it fits", () => {
    expect(pageOf("short", 0, 100)).toEqual({ chunk: "short" });
  });

  it("covers the text exactly across pages without splitting a fence", () => {
    const body = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i}\n\n\`\`\`\ncode ${i}\nmore ${i}\n\`\`\`\n`
    ).join("\n");
    let offset = 0;
    let rebuilt = "";
    for (let guard = 0; guard < 100; guard++) {
      const { chunk, nextOffset } = pageOf(body, offset, 120);
      rebuilt += chunk;
      expect((chunk.match(/```/g) ?? []).length % 2).toBe(0);
      if (nextOffset === undefined) break;
      expect(nextOffset).toBeGreaterThan(offset);
      offset = nextOffset;
    }
    expect(rebuilt).toBe(body);
  });
});

describe("parseCursor", () => {
  it("rejects values outside the text", () => {
    expect(() => parseCursor("-1", 10)).toThrow();
    expect(() => parseCursor("11", 10)).toThrow();
    expect(() => parseCursor("abc", 10)).toThrow();
    expect(parseCursor(undefined, 10)).toBe(0);
    expect(parseCursor("4", 10)).toBe(4);
  });
});

describe("draft edits", () => {
  it("replaces one section and keeps the rest", () => {
    const next = replaceSection(
      doc,
      "errors",
      "## Errors\n\n422 on bad input."
    );
    expect(next).toContain("422 on bad input.");
    expect(next).not.toContain("409 on duplicate.");
    expect(next).toContain("Second create section.");
  });

  it("throws with the known ids for an unknown section", () => {
    expect(() => replaceSection(doc, "missing", "x")).toThrow(/orders-api/);
  });

  it("appends with one blank line between parts", () => {
    expect(appendToBody("a\n\n\n", "b")).toBe("a\n\nb");
    expect(appendToBody("", "b")).toBe("b");
  });
});

describe("parseSections — scale", () => {
  it("parses a page of many short headings in linear time", () => {
    const pageWith = (headings: number) =>
      Array.from({ length: headings }, (_, i) => `# h${i}`).join("\n");
    const fastest = (text: string) =>
      Math.min(
        ...Array.from({ length: 3 }, () => {
          const started = performance.now();
          parseSections(text);
          return performance.now() - started;
        })
      );
    const body = pageWith(60_000);
    const sections = parseSections(body);
    // Eight times the page: linear work takes about 8 times as long and
    // quadratic work 64, on a slow machine as on a fast one.
    expect(fastest(body) / fastest(pageWith(7_500))).toBeLessThan(28);
    expect(sections).toHaveLength(60_000);
    expect(sections[0]?.end).toBe(sections[1]?.start);
    expect(sections.at(-1)?.end).toBe(body.length);
  });
});

describe("pageOf — oversized structures", () => {
  it("splits a single line longer than the page at the limit", () => {
    const line = "x".repeat(250);
    const first = pageOf(line, 0, 100);
    expect(first.chunk).toHaveLength(100);
    expect(first.nextOffset).toBe(100);
  });
});

describe("parseSections: Markdown edge cases", () => {
  it("keeps a fence open until the same marker at least as long", () => {
    const body = [
      "````md",
      "```",
      "## inside",
      "~~~",
      "````",
      "## Outside",
    ].join("\n");
    expect(parseSections(body).map((s) => s.title)).toEqual(["Outside"]);
  });

  it("reads indented and CRLF headings", () => {
    const body = "   ## Indented\r\ntext\r\n## Windows\r\n";
    expect(parseSections(body).map((s) => s.title)).toEqual([
      "Indented",
      "Windows",
    ]);
  });

  it("never gives two sections the same id", () => {
    const body = ["## Setup", "## Setup", "## Setup 2"].join("\n");
    const ids = parseSections(body).map((s) => s.id);
    expect(new Set(ids).size).toBe(3);
  });
});
