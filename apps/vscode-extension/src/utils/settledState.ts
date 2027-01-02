import type { ExtensionContext, Memento } from "vscode";

const SETTLE_MS = 3000;

export class SettledState {
  private recent = new Map<string, { value: unknown; at: number }>();

  constructor(private memento: Memento) {}

  get<T>(key: string): T | undefined {
    const written = this.recent.get(key);
    return written && this.isFresh(written.at)
      ? (structuredClone(written.value) as T)
      : this.memento.get<T>(key);
  }

  async update(key: string, value: unknown): Promise<void> {
    this.recent.set(key, {
      value: structuredClone(value),
      at: performance.now(),
    });
    await Promise.all(
      [...this.recent].map(([name, written]) => {
        if (this.isFresh(written.at)) {
          return this.memento.update(name, written.value);
        }
        this.recent.delete(name);
      })
    );
  }

  private isFresh(at: number): boolean {
    return performance.now() - at < SETTLE_MS;
  }
}

const states = new WeakMap<Memento, SettledState>();

export function globalStateOf({
  globalState,
}: Pick<ExtensionContext, "globalState">): SettledState {
  const state = states.get(globalState) ?? new SettledState(globalState);
  states.set(globalState, state);
  return state;
}
