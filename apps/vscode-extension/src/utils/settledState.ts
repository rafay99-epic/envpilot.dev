import { randomUUID } from "crypto";
import type { ExtensionContext, Memento } from "vscode";

const SETTLE_MS = 3000;
const SEEN_KEY = "envpilot.seenWrites";
const SEEN_MS = 60_000;

type SeenWrites = Record<string, { write: number; at: number }>;

interface Written {
  value: unknown;
  at: number;
  write: number;
}

export class SettledState {
  private readonly windowId = randomUUID();
  private writes = 0;
  private recent = new Map<string, Written>();

  constructor(private memento: Memento) {}

  get<T>(key: string): T | undefined {
    const hidden = this.hiddenWrite(key);
    return structuredClone(
      hidden ? (hidden.value as T) : this.memento.get<T>(key)
    );
  }

  async update(key: string, value: unknown): Promise<void> {
    const written = {
      value: structuredClone(value),
      at: Infinity,
      write: ++this.writes,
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
    const values = [...this.recent].filter(
      ([name]) => name === key || this.hiddenWrite(name)
    );
    const now = Date.now();
    const seen = Object.entries(this.seenWrites()).filter(
      ([, { at }]) => now - at < SEEN_MS
    );
    await Promise.all([
      ...values.map(([name, { value }]) => this.memento.update(name, value)),
      this.memento.update(SEEN_KEY, {
        ...Object.fromEntries(seen),
        [this.windowId]: { write: this.writes, at: now },
      }),
    ]);
  }

  private seenWrites(): SeenWrites {
    return this.memento.get<SeenWrites>(SEEN_KEY) ?? {};
  }

  private hiddenWrite(key: string): Written | undefined {
    const written = this.recent.get(key);
    if (!written || performance.now() - written.at >= SETTLE_MS) return;
    const seen = this.seenWrites()[this.windowId]?.write ?? 0;
    return seen < written.write ? written : undefined;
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
