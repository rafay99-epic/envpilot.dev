import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { shellQuote } from "./shell.js";

declare const __CLI_BINARY__: boolean | undefined;

/** Whether this is the single-file build, which has no Node or script path. */
export const IS_BINARY = typeof __CLI_BINARY__ !== "undefined";

/** What starts this CLI again: a program, and the script it needs, if any. */
export function selfCommand(): string[] {
  if (IS_BINARY) return [process.execPath];
  const script = process.argv[1];
  return script ? [process.execPath, realpathSync(script)] : [];
}

/** The command that updates this copy of the CLI. */
export function updateCommand(): string {
  const [program = "", script = ""] = selfCommand();
  if (/\/Cellar\/envpilot\//.test(`${program} ${script}`)) {
    return "brew upgrade envpilot";
  }
  if (!IS_BINARY) return "npm install -g @envpilot/cli@latest";
  if (process.platform === "win32") {
    return "download it again from https://docs.envpilot.dev/cli/overview";
  }
  const folder = dirname(program);
  const install = "curl -fsSL https://www.envpilot.dev/install.sh |";
  return folder === join(homedir(), ".local/bin")
    ? `${install} sh`
    : `${install} ENVPILOT_INSTALL_DIR=${shellQuote(folder)} sh`;
}
