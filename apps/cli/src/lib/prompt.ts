import inquirer from "inquirer";
import { CLIError, ErrorCodes } from "./errors.js";
import { isJsonOutput } from "./json-output.js";

const isOn = (value: string | undefined): boolean =>
  value !== undefined && !["", "0", "false"].includes(value.toLowerCase());

export function canPrompt(): boolean {
  return (
    Boolean(process.stdin.isTTY) &&
    !isOn(process.env.CI) &&
    !isOn(process.env.ENVPILOT_NONINTERACTIVE)
  );
}

/** Signing in and linking print to stdout, which a pipe, `$(...)` or `--json` owns. */
export function canSetUp(): boolean {
  return canPrompt() && Boolean(process.stdout.isTTY) && !isJsonOutput();
}

/**
 * The only way to prompt. `instead` names the flag that answers the question,
 * and is what a script or agent gets in place of a prompt nobody can answer.
 */
export function ask(instead: string): typeof inquirer.prompt {
  if (!canPrompt()) {
    throw new CLIError(
      "This needs an answer, and there is no terminal to ask in.",
      ErrorCodes.NEEDS_INPUT,
      instead
    );
  }
  return inquirer.prompt;
}
