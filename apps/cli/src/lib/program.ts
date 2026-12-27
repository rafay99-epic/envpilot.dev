import { Command } from "commander";
import { hookCommand } from "../commands/hook.js";
import { CLI_VERSION } from "./cli-version.js";
import { getCommandCatalog } from "./command-catalog.js";
import { CLIError, ErrorCodes } from "./errors.js";
import { enableJsonOutput, isJsonOutput, printJson } from "./json-output.js";
import { enforceVersion } from "./version-check.js";
import { setCommandContext } from "./sentry.js";

export function createProgram(): Command {
  const program = new Command();

  program
    .name("envpilot")
    .description("Envpilot CLI - Sync, secure, and share environment variables")
    .version(CLI_VERSION)
    // Required so subcommands (like `run`) can use passThroughOptions()
    // to forward args/flags to a spawned child process after `--`.
    .enablePositionalOptions();

  for (const command of getCommandCatalog()) {
    if (!command.topLevel) continue;
    if (command.createCommand) {
      program.addCommand(command.createCommand());
    }
  }

  // Called by the git hooks we install, not by people.
  program.addCommand(hookCommand, { hidden: true });

  // Enforce the version policy BEFORE any command runs (parseAsync awaits this).
  // Below the server's minimum supported version → hard-block and exit, since
  // the command would otherwise call server/Convex contracts that no longer
  // exist. Merely-outdated just prints a soft update notice and proceeds.
  // `--version`/`--help` short-circuit Commander before actions, so they are
  // naturally exempt (users can always check their version / read help).
  program.hook("preAction", async (_command, actionCommand) => {
    setCommandContext(actionCommand.name());
    if (actionCommand.optsWithGlobals().json) enableJsonOutput();
    // Git is waiting on this one, and it must never fail a checkout.
    if (actionCommand.parent === hookCommand) return;
    const blocked = await enforceVersion();
    if (blocked && isJsonOutput()) {
      throw new CLIError(
        "This CLI version is no longer supported.",
        ErrorCodes.UPGRADE_REQUIRED,
        "The command that updates it is on stderr."
      );
    }
    if (blocked) process.exit(1);
  });

  reportUsageErrors(program);
  return program;
}

/** A mistyped flag is refused before any command runs, `--json` or not. */
function reportUsageErrors(command: Command): void {
  command.configureOutput({
    outputError: (message, write) => {
      const [name, ...rest] = process.argv.slice(2);
      if (name === "run" || !rest.includes("--json")) return write(message);
      printJson({
        error: {
          code: ErrorCodes.INVALID_INPUT,
          message: message.replace(/^error: /, "").trim(),
        },
      });
    },
  });
  command.commands.forEach(reportUsageErrors);
}
