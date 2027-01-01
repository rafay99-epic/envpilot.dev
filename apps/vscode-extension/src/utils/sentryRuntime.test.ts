import { describe, it, expect, vi } from "vitest";
import { Scope } from "@sentry/node";

vi.mock("vscode", () => ({ env: { isTelemetryEnabled: true } }));

import { createClient } from "./sentryRuntime";

describe("crash reports", () => {
  it("carry our own error only, with no hostname, home path or foreign output", async () => {
    const sent: string[] = [];
    const listeners = process.listenerCount("uncaughtException");
    const client = createClient("https://key@o1.ingest.sentry.io/1", () => ({
      send: async (envelope) => {
        sent.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => true,
    }));
    client.init();
    console.info("another extension says hunter2");

    client.captureException(
      new Error("EACCES: /Users/some one/app/.env.local"),
      {},
      new Scope()
    );
    await client.flush(1000);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("EACCES: /~/app/.env.local");
    expect(sent[0]).not.toContain("some one");
    expect(sent[0]).not.toContain("hunter2");
    expect(sent[0]).not.toContain("server_name");
    expect(process.listenerCount("uncaughtException")).toBe(listeners);
  });
});
