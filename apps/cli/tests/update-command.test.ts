import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const { execPath } = process;
afterEach(() => {
  process.execPath = execPath;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.skipIf(process.platform === "win32").each([
  [join(homedir(), ".local/bin/envpilot"), "| sh"],
  [
    "/opt/$team/it's/envpilot",
    "| ENVPILOT_INSTALL_DIR='/opt/$team/it'\\''s' sh",
  ],
  [
    "/opt/homebrew/Cellar/envpilot/1.29.0/bin/envpilot",
    "brew upgrade envpilot",
  ],
])("updates the copy at %s", async (path, ending) => {
  vi.stubGlobal("__CLI_BINARY__", true);
  process.execPath = path;
  const { updateCommand } = await import("../src/lib/self.js");

  expect(updateCommand().endsWith(ending)).toBe(true);
});
