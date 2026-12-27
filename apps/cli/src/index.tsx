#!/usr/bin/env node

import { initSentry } from "./lib/sentry.js";
import { handleError } from "./lib/errors.js";
import { createProgram } from "./lib/program.js";
import { openTUI, isInteractiveTerminal } from "./ui/render-tui.js";

initSentry();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const shouldOpenTUI =
    process.env.ENVPILOT_TUI_CHILD !== "1" &&
    args.length === 0 &&
    isInteractiveTerminal();

  if (shouldOpenTUI) {
    await openTUI();
  } else {
    const program = createProgram();
    await program.parseAsync();
  }
}

main().catch(handleError);
