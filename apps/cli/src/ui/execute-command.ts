import { spawn } from "node:child_process";
import { selfCommand } from "../lib/self.js";

export async function executeCommand(argv: string[]): Promise<number> {
  // Without this the child inherits a stdin stuck in Ink's raw mode and hangs.
  if (process.stdin.isTTY && process.stdin.isRaw) {
    process.stdin.setRawMode(false);
  }
  process.stdin.pause();

  const [program = process.execPath, ...script] = selfCommand();
  return new Promise<number>((resolve, reject) => {
    const child = spawn(program, [...script, ...argv], {
      stdio: "inherit",
      env: {
        ...process.env,
        ENVPILOT_TUI_CHILD: "1",
      },
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      resolve(code ?? 0);
    });
  });
}
