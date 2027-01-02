import { describe, expect, it, vi } from "vitest";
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
    otherWindow: (changes: Record<string, unknown>) => {
      memory = { ...memory, ...changes };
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
    expect(writes.at(-1)).toMatchObject({
      device: "d1",
      links: ["p1"],
      notice: true,
    });
  });

  it("follows another window's newer value instead of restoring its own", async () => {
    const { context, otherWindow, writes } = lateEchoes();
    await globalStateOf(context).update("links", ["p1"]);
    otherWindow({ links: [] });
    expect(globalStateOf(context).get("links")).toEqual([]);
    await globalStateOf(context).update("notice", true);
    expect(writes.at(-1)).toMatchObject({ links: [], notice: true });
  });

  it("follows another window that goes back to the previous value", async () => {
    const { context, otherWindow, writes } = lateEchoes();
    await globalStateOf(context).update("links", []);
    await globalStateOf(context).update("links", ["p1"]);
    otherWindow({ links: [] });
    expect(globalStateOf(context).get("links")).toEqual([]);
    await globalStateOf(context).update("notice", true);
    expect(writes.at(-1)).toMatchObject({ links: [], notice: true });
  });

  it("sees through replays of several quick writes, also when a value returns", async () => {
    const { context, replay } = lateEchoes();
    const state = globalStateOf(context);
    await state.update("links", ["p1"]);
    await state.update("links", ["p1", "p2"]);
    await state.update("links", ["p1"]);
    replay(1);
    expect(state.get("links")).toEqual(["p1"]);
    replay(0);
    expect(state.get("links")).toEqual(["p1"]);
  });

  it("still notices a replay when the caller edits the list it read", async () => {
    const { context, replay } = lateEchoes();
    const state = globalStateOf(context);
    await state.update("links", ["p1"]);
    const links = state.get<string[]>("links") ?? [];
    links.push("p2");
    await state.update("links", links);
    replay(0);
    expect(state.get("links")).toEqual(["p1", "p2"]);
  });

  it("saves again when a replay lands just before the write goes out", async () => {
    let memory: Record<string, unknown> = {};
    let saved: Record<string, unknown> = {};
    let isReplayed = false;
    const globalState = {
      get: (key: string) => memory[key],
      update: async (key: string, value: unknown) => {
        memory[key] = value;
        await Promise.resolve();
        if (!isReplayed) memory = {};
        isReplayed = true;
        saved = structuredClone(memory);
      },
    };
    const state = globalStateOf({ globalState } as unknown as ExtensionContext);
    await state.update("links", ["p1"]);
    expect(saved).toMatchObject({ links: ["p1"] });
  });

  it("does not show an old value while a slow write is still running", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    const globalState = {
      get: () => undefined,
      update: () => new Promise((resolve) => setTimeout(resolve, 10_000)),
    };
    const state = globalStateOf({ globalState } as unknown as ExtensionContext);
    void state.update("links", ["p1"]);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(state.get("links")).toEqual(["p1"]);
    vi.useRealTimers();
  });
});
