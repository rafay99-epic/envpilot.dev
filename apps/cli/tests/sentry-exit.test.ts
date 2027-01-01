import { getClient } from "@sentry/node";
import { afterEach, expect, it, vi } from "vitest";
import { initSentry } from "../src/lib/sentry.js";

afterEach(() => vi.unstubAllGlobals());

it("sends nothing when a command ends well, so a slow Sentry cannot hold it", () => {
  vi.stubGlobal("__CLI_SENTRY_DSN__", "http://key@127.0.0.1:9/1");
  initSentry();

  expect(getClient()?.getIntegrationByName("ProcessSession")).toBeUndefined();
  expect(getClient()?.getOptions().sendClientReports).toBe(false);
  expect(
    getClient()?.getIntegrationByName("OnUncaughtException")
  ).toBeDefined();
});
