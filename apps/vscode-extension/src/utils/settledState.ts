import type { ExtensionContext, Memento } from "vscode";

const SETTLE_MS = 3000;

interface Written {
  value: unknown;
  at: number;
  replaced: Set<string | undefined>;
}

export class SettledState {
  private recent = new Map<string, Written>();

  constructor(private memento: Memento) {}

  get<T>(key: string): T | undefined {
    const hidden = this.hiddenWrite(key);
    return structuredClone(
      hidden ? (hidden.value as T) : this.memento.get<T>(key)
    );
  }

  async update(key: string, value: unknown): Promise<void> {
    const replaced = new Set(this.freshWrite(key)?.replaced);
    replaced.add(JSON.stringify(this.get(key)));
    replaced.add(JSON.stringify(this.memento.get(key)));
    replaced.delete(JSON.stringify(value));
    const written = {
      value: structuredClone(value),
      at: Infinity,
      replaced,
    };
    this.recent.set(key, written);
    try {
      await this.save(key);
      if (this.hiddenWrite(key)) await this.save(key);
    } finally {
      written.at = performance.now();
    }
  }

  private async save(key: string): Promise<void> {
    await Promise.all(
      [...this.recent]
        .filter(([name]) => name === key || this.hiddenWrite(name))
        .map(([name, { value }]) => this.memento.update(name, value))
    );
  }

  private hiddenWrite(key: string): Written | undefined {
    const written = this.freshWrite(key);
    return written?.replaced.has(JSON.stringify(this.memento.get(key)))
      ? written
      : undefined;
  }

  private freshWrite(key: string): Written | undefined {
    const written = this.recent.get(key);
    return written && performance.now() - written.at < SETTLE_MS
      ? written
      : undefined;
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
