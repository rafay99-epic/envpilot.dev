import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { render } from "ink";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLIApp } from "../src/ui/app.js";
import { allChoices } from "../src/ui/home.js";

const { listVariables, session } = vi.hoisted(() => ({
  listVariables: vi.fn(),
  session: { signedIn: true },
}));
vi.mock("../src/lib/api.js", () => ({
  createAPIClient: () => ({ listVariables }),
}));
vi.mock("../src/lib/config.js", async (original) => ({
  ...(await original<object>()),
  isAuthenticated: () => session.signedIn,
  getUser: () => ({ email: "sam@example.com" }),
}));

const DOWN = "\u001b[B";
const ENTER = "\r";
const ESC = "\u001b";

let dir: string;
let screen: ReturnType<typeof open> | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "envpilot-home-"));
  writeFileSync(join(dir, ".git"), "");
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  session.signedIn = true;
});
afterEach(() => {
  screen?.close();
  screen = undefined;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function link(environment = "development"): void {
  const project = {
    projectId: "prj_web",
    organizationId: "org_acme",
    projectName: "Web",
    organizationName: "Acme",
    environment,
  };
  writeFileSync(
    join(dir, ".envpilot"),
    JSON.stringify({
      version: 1,
      activeProjectId: "prj_web",
      projects: [project],
    })
  );
}

function remote(values: Record<string, string>, meta = {}): void {
  listVariables.mockResolvedValue({
    variables: Object.entries(values).map(([key, value]) => ({ key, value })),
    meta: { hasWriteAccess: true, environmentScope: null, ...meta },
    decryptionFailures: [],
    truncatedAt: undefined,
  });
}

function open() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => {},
    ref: () => {},
    unref: () => {},
  });
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 40 });
  let frame = "";
  stdout.on("data", (chunk) => (frame = String(chunk)));
  const chosen: string[][] = [];
  const app = render(
    createElement(CLIApp, { onSelect: (argv) => void chosen.push(argv) }),
    {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
    }
  );
  return {
    chosen,
    close: () => app.unmount(),
    frame: () => frame,
    shows: (text: string) =>
      vi.waitFor(() => expect(frame).toContain(text), { timeout: 5000 }),
    /** One key at a time, each drawn before the next. */
    press: async (...keys: string[]) => {
      for (const key of keys) {
        stdin.write(key);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    },
  };
}

it("offers only to sign in when nobody is", async () => {
  session.signedIn = false;
  screen = open();
  await screen.shows("You are not signed in.");
  await screen.press(ENTER);
  expect(screen.chosen).toEqual([["login"]]);
});

it("connects a folder that has no project, and repairs a damaged one", async () => {
  screen = open();
  await screen.shows("This folder is not connected to a project yet.");
  await screen.press(ENTER);
  expect(screen.chosen).toEqual([["init"]]);
  screen.close();

  link("prodution");
  screen = open();
  await screen.shows("connection to its project is damaged");
  await screen.press(ENTER);
  expect(screen.chosen).toEqual([["init", "--force"]]);
});

it("names what differs from Envpilot and never shows a value", async () => {
  link();
  remote({ SAME: "s3cret-same", CHANGED: "s3cret-new", MISSING: "s3cret-far" });
  writeFileSync(
    join(dir, ".env.local"),
    "SAME=s3cret-same\nCHANGED=s3cret-old\nMINE=s3cret-mine\n"
  );
  screen = open();
  await screen.shows("Missing here: MISSING");
  await screen.shows("Different from Envpilot: CHANGED");
  await screen.shows("Only here: MINE (getting the latest removes it)");
  expect(screen.frame()).not.toContain("s3cret");
});

it("does not warn about removing keys when Envpilot has none", async () => {
  link();
  remote({});
  writeFileSync(join(dir, ".env.local"), "MINE=1\n");
  screen = open();
  await screen.shows("Only here: MINE");
  expect(screen.frame()).not.toContain("removes");
});

it("says when the file is up to date, or not there yet", async () => {
  link();
  remote({ A: "1", B: "2" });
  screen = open();
  await screen.shows("Not on this computer yet. 2 variables to get.");
  expect(screen.frame()).not.toContain("Send my changes");
  screen.close();

  writeFileSync(join(dir, ".env.local"), "A=1\nB=2\n");
  screen = open();
  await screen.shows("Up to date");
  await screen.shows("Send my changes");
});

it("does not offer to send changes to someone who may only read", async () => {
  link();
  remote({ A: "1" }, { hasWriteAccess: false });
  writeFileSync(join(dir, ".env.local"), "A=2\n");
  screen = open();
  await screen.shows("Different from Envpilot: A");
  expect(screen.frame()).not.toContain("Send my changes");
});

it("never calls a file up to date when it could not check", async () => {
  link();
  writeFileSync(join(dir, ".env.local"), "A=1\n");
  listVariables.mockRejectedValue(new Error("fetch failed"));
  screen = open();
  await screen.shows("Not checked. fetch failed");
  screen.close();

  remote({}, { environmentScope: ["staging"] });
  screen = open();
  await screen.shows("Not checked. You do not have access to development.");
});

it("keeps the selection when the check adds a choice above it", async () => {
  link();
  writeFileSync(join(dir, ".env.local"), "A=1\n");
  let answer = (): void => {};
  listVariables.mockReturnValue(
    new Promise((resolve) => {
      answer = () =>
        resolve({
          variables: [{ key: "A", value: "1" }],
          meta: { hasWriteAccess: true },
          decryptionFailures: [],
        });
    })
  );
  screen = open();
  await screen.shows("Checking…");
  await screen.press(DOWN);
  answer();
  await screen.shows("Send my changes");
  await screen.press(ENTER);
  expect(screen.chosen).toEqual([["secrets", "set"]]);
});

it("searches every command, and Esc goes back", async () => {
  session.signedIn = false;
  screen = open();
  await screen.shows("All commands");
  await screen.press(DOWN, ENTER, "p", "u", "l", "l");
  await screen.shows("Find a command: pull");
  await screen.press(ESC);
  await screen.shows("You are not signed in.");
  await screen.press(ENTER, "p", "u", "l", "l", ENTER);
  expect(screen.chosen).toEqual([["pull"]]);
});

it("keeps every letter when they arrive faster than it draws", async () => {
  session.signedIn = false;
  screen = open();
  await screen.shows("All commands");
  await screen.press(DOWN, ENTER);
  await Promise.all(["u", "s", "a", "g", "e"].map((key) => screen?.press(key)));
  await screen.shows("Find a command: usage");
});

it("never prints every secret from the menu", () => {
  expect(allChoices("export")[0]?.argv).toEqual(["export", "--help"]);
});
