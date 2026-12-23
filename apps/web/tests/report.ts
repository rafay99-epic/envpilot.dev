import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

import { GRID_ATTACHMENT, type Cell, type GridRow } from "./roles/grid";
import { PEOPLE, type PersonName } from "./world";

const OUT = path.resolve(__dirname, "../test-report");

const COLUMNS: Record<PersonName, string> = {
  owner: "Owner",
  pm: "Project manager",
  lead: "Team lead",
  dev: "Developer",
  editor: "Editor",
  viewer: "Viewer",
  colleague: "Lead, not on the project",
  stranger: "Other company",
};
const WORDS: Record<Cell["got"], string> = {
  yes: "can",
  request: "asks",
  no: "no",
  broken: "broken",
};

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
// Playwright colours its messages for a terminal.
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

/** Writes test-report/index.html: who can do what, and a video per flow. */
export default class RoleReport implements Reporter {
  private readonly results = new Map<string, [TestCase, TestResult]>();

  private order: string[] = [];

  onBegin(_config: FullConfig, suite: Suite): void {
    this.order = suite.allTests().map((test) => test.id);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // A retry replaces the attempt before it.
    this.results.set(test.id, [test, result]);
  }

  onEnd(run: FullResult): void {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT);

    const rows: GridRow[] = [];
    const others: Array<[TestCase, TestResult]> = [];
    for (const id of this.order) {
      const entry = this.results.get(id);
      if (!entry) continue;
      const [test, result] = entry;
      const grid = result.attachments.find((a) => a.name === GRID_ATTACHMENT);
      if (grid?.body) rows.push(JSON.parse(grid.body.toString()) as GridRow);
      else others.push([test, result]);
    }
    const cells = rows.flatMap((row) => row.cells);
    const wrong = cells.filter((cell) => cell.got !== cell.expected).length;
    const failed = others.filter(([, r]) => r.status !== "passed").length;

    writeFileSync(
      path.join(OUT, "index.html"),
      page(`
        <header>
          <h1 class="${run.status === "passed" ? "" : "bad"}">${
            run.status === "passed" ? "Everything works" : "Something broke"
          }</h1>
          <p>${cells.length - wrong} of ${cells.length} role checks right.
          ${others.length - failed} of ${others.length} tests passed.
          ${Math.round(run.duration / 1000)} seconds.</p>
        </header>
        ${this.failures(others)}
        ${rows.length ? gridTable(rows) : ""}
        ${this.flows(others)}`)
    );
    console.log(`\nResults: ${path.join(OUT, "index.html")}`);
  }

  private failures(tests: Array<[TestCase, TestResult]>): string {
    return tests
      .filter(([, result]) => result.status !== "passed")
      .map(
        ([test, result]) =>
          `<section class="failure"><h2>${escape(test.title)}</h2>
          <pre>${escape(plain(result.error?.message ?? result.status))}</pre>
          </section>`
      )
      .join("");
  }

  private flows(tests: Array<[TestCase, TestResult]>): string {
    const items = tests
      .map(([test, result], index) => {
        const videos = result.attachments
          .filter((a) => a.path && a.name.startsWith("video: "))
          .map((video, part) => {
            const file = `${index}-${part}.webm`;
            copyFileSync(video.path!, path.join(OUT, file));
            const frame = result.attachments.find(
              (a) => a.name === video.name.replace("video", "last frame")
            );
            const poster = frame?.body
              ? `poster="data:image/jpeg;base64,${frame.body.toString("base64")}"`
              : "";
            return `<figure><video src="${file}" ${poster} controls preload="none"></video>
              <figcaption>${escape(video.name.slice(7))}</figcaption></figure>`;
          })
          .join("");
        const passed = result.status === "passed";
        return `<li><h3><b class="${passed ? "can" : "wrong"}">${
          passed ? "pass" : "fail"
        }</b> ${escape(test.title)}</h3><div class="videos">${videos}</div></li>`;
      })
      // The ones with something to watch come first.
      .sort(
        (a, b) => Number(b.includes("<video")) - Number(a.includes("<video"))
      )
      .join("");
    return (
      items && `<section><h2>Flows and rules</h2><ul>${items}</ul></section>`
    );
  }
}

function gridTable(rows: GridRow[]): string {
  const byResource = Map.groupBy(rows, (row) => row.resource);
  const cell = ({ person, expected, got, detail }: Cell, title: string) => {
    const right = got === expected;
    const what = `${title}, ${COLUMNS[person]}. Expected: ${WORDS[expected]}. Got: ${WORDS[got]}. ${detail}`;
    return `<td><button class="${right ? (got === "yes" ? "can" : got) : "wrong"}"
      data-detail="${escape(what)}">${WORDS[got]}</button></td>`;
  };
  const body = [...byResource]
    .map(
      ([resource, group]) => `<tbody>
        <tr><th colspan="${PEOPLE.length + 1}" class="resource">${escape(resource)}</th></tr>
        ${group
          .map((row) => {
            const name = [row.action, row.environment].filter(Boolean);
            return `<tr><th scope="row">${escape(row.action)}
              <i>${escape(row.environment ?? "")}</i></th>
              ${row.cells
                .map((c) => cell(c, `${resource}: ${name.join(", ")}`))
                .join("")}</tr>`;
          })
          .join("")}</tbody>`
    )
    .join("");
  return `<section><h2>Who can do what</h2>
    <p>Click a square to see what was expected and what the product said.</p>
    <div class="scroll"><table><thead><tr><td></td>${PEOPLE.map(
      (person) => `<th scope="col">${COLUMNS[person]}</th>`
    ).join("")}</tr></thead>${body}</table></div>
    <output id="detail"></output></section>`;
}

function page(content: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Envpilot test results</title>
<style>
  :root { color-scheme: dark; --line: #262626; --good: #4ade80; --ask: #fbbf24; --bad: #f87171; }
  body { margin: 0 auto; max-width: 1200px; padding: 32px 16px 96px; background: #000; color: #fff; font: 14px/1.5 system-ui, sans-serif; }
  h1 { font-size: 28px; margin: 0; } h2 { font-size: 18px; margin: 40px 0 8px; } h3 { font-size: 14px; margin: 0; font-weight: 500; }
  .bad, .failure h2 { color: var(--bad); }
  p { margin: 4px 0 12px; }
  pre { overflow: auto; padding: 12px; border: 1px solid var(--bad); font-size: 12px; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid var(--line); padding: 0; text-align: center; font-weight: 400; }
  thead th { padding: 8px 4px; font-size: 12px; vertical-align: bottom; }
  tbody th { padding: 4px 12px 4px 0; text-align: left; white-space: nowrap; }
  th.resource { padding-top: 24px; font-weight: 600; }
  i { font-style: normal; margin-left: 8px; font-size: 12px; opacity: .7; }
  td button { width: 100%; padding: 6px 4px; border: 0; background: none; color: #fff; font: inherit; font-size: 12px; cursor: pointer; }
  td button:hover, td button:focus-visible { background: #1f1f1f; outline: 0; }
  .can { color: var(--good) !important; } .request { color: var(--ask) !important; } .no { opacity: .45; }
  .wrong { background: var(--bad) !important; color: #000 !important; font-weight: 700; }
  output { position: fixed; inset: auto 0 0; padding: 14px 24px; background: #111; border-top: 1px solid var(--line); }
  output:empty { display: none; }
  ul { list-style: none; margin: 0; padding: 0; } li { padding: 12px 0; border-bottom: 1px solid var(--line); }
  li:has(video) { display: inline-block; vertical-align: top; width: min(370px, 100%); margin-right: 16px; border: 0; } li:has(figure + figure) { display: block; width: auto; }
  h3 b { display: inline-block; min-width: 32px; font-size: 12px; } h3 b.wrong { padding: 0 6px; min-width: 0; }
  .videos { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(360px, 100%), 1fr)); gap: 12px; }
  figure { margin: 12px 0 0; } video { width: 100%; border: 1px solid var(--line); } figcaption { font-size: 12px; }
</style>
${content}
<script>
  // The runs are quick; half speed is about right to follow.
  for (const video of document.querySelectorAll("video")) video.defaultPlaybackRate = video.playbackRate = 0.5;
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-detail]");
    if (button) document.getElementById("detail").textContent = button.dataset.detail;
  });
</script></html>`;
}
