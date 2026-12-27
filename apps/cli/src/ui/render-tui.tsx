import { refreshesSettled } from "../lib/api.js";
import { executeCommand } from "./execute-command.js";

export function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
}

export async function openTUI(): Promise<void> {
  const [{ render }, { CLIApp }, { PressAnyKey }] = await Promise.all([
    import("ink"),
    import("./app.js"),
    import("./press-any-key.js"),
  ]);

  const runCycle = async (): Promise<boolean> => {
    let selectedArgv: string[] | null = null;

    const app = render(
      <CLIApp
        onSelect={(argv: string[]) => {
          selectedArgv = argv;
        }}
      />
    );

    await app.waitUntilExit();

    if (!selectedArgv) {
      return false;
    }

    await executeCommand(selectedArgv);

    let quit = false;
    const prompt = render(
      <PressAnyKey
        onResolve={(q) => {
          quit = q;
        }}
      />
    );

    await prompt.waitUntilExit();

    return !quit;
  };

  await new Promise<void>((resolve, reject) => {
    const runNext = (): void => {
      void runCycle().then((continueRunning) => {
        if (continueRunning) {
          runNext();
        } else {
          resolve();
        }
      }, reject);
    };

    runNext();
  });

  // The check of the .env file may still be waiting for an answer.
  await refreshesSettled();
  process.exit();
}
