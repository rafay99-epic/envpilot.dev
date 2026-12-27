import { Command } from "commander";
import { openTUI, isInteractiveTerminal } from "../ui/render-tui.js";

export function createUICommand(): Command {
  return new Command("ui")
    .alias("dashboard")
    .description("Open the interactive Ink-powered terminal UI")
    .action(async () => {
      if (process.env.ENVPILOT_TUI_CHILD === "1") {
        return;
      }

      if (!isInteractiveTerminal()) {
        console.error(
          "The interactive dashboard requires an interactive terminal (TTY). Run `envpilot --help` for command usage."
        );
        process.exit(1);
      }

      await openTUI();
    });
}
