import { describe, expect, it } from "vitest";
import { globalStateOf } from "./settledState";
import type { ExtensionContext } from "vscode";

function lateEchoes() {
  let memory: Record<string, unknown> = {};
  const writes: Array<Record<string, unknown>> = [];
  return {
    writes,
    replay: (index: number) => {
      memory = structuredClone(writes[index]);
    },
    context: {
      globalState: {
        get: (key: string) => memory[key],
        update: async (key: string, value: unknown) => {
          memory[key] = value;
          writes.push(structuredClone(memory));
        },
      },
    } as unknown as ExtensionContext,
  };
}

describe("globalStateOf", () => {
  it("keeps a new value readable when VS Code replays an older write", async () => {
    const { context, replay } = lateEchoes();
    await globalStateOf(context).update("device", "d1");
    await globalStateOf(context).update("links", ["p1"]);
    replay(0);
    expect(context.globalState.get("links")).toBeUndefined();
    expect(globalStateOf(context).get("links")).toEqual(["p1"]);
  });

  it("does not lose that value for good when another key is written next", async () => {
    const { context, replay, writes } = lateEchoes();
    await globalStateOf(context).update("device", "d1");
    await globalStateOf(context).update("links", ["p1"]);
    replay(0);
    await globalStateOf(context).update("notice", true);
    expect(writes.at(-1)).toEqual({
      device: "d1",
      links: ["p1"],
      notice: true,
    });
  });
});
