import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  captureError: vi.fn(),
  flushSentry: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/lib/sentry.js", () => sentry);

import {
  CLIError,
  ErrorCodes,
  handleError,
  isConnectivityError,
} from "../src/lib/errors.js";

describe("CLI error telemetry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports operational failures with safe diagnostic tags", async () => {
    const error = Object.assign(new Error("Refresh unavailable"), {
      code: "SESSION_REFRESH_RETRY",
      statusCode: 0,
    });

    await expect(handleError(error)).rejects.toThrow("exit:1");

    expect(sentry.captureError).toHaveBeenCalledWith(error, {
      errorType: "Error",
      errorCode: "SESSION_REFRESH_RETRY",
      statusCode: "0",
    });
    expect(sentry.flushSentry).toHaveBeenCalledOnce();
  });

  it("does not report a refresh that could not reach WorkOS", async () => {
    const error = Object.assign(new Error("Session refresh timed out."), {
      code: "SESSION_REFRESH_OFFLINE",
      statusCode: 0,
    });

    await expect(handleError(error)).rejects.toThrow("exit:1");

    expect(sentry.captureError).not.toHaveBeenCalled();
  });

  it("does not report a connect timeout", async () => {
    const error = new TypeError("fetch failed", {
      cause: Object.assign(new Error("Connect Timeout Error"), {
        code: "UND_ERR_CONNECT_TIMEOUT",
      }),
    });

    await expect(handleError(error)).rejects.toThrow("exit:1");

    expect(sentry.captureError).not.toHaveBeenCalled();
  });

  it("still reports a server error whose message mentions the network", async () => {
    const error = Object.assign(new Error("NETWORK_URL failed validation"), {
      code: "SERVER_ERROR",
      statusCode: 500,
    });

    await expect(handleError(error)).rejects.toThrow();

    expect(sentry.captureError).toHaveBeenCalledOnce();
  });

  it("still reports a server-side vault failure about the network", async () => {
    const error = new Error(
      "[CONVEX A(features/variables/values:pullValues)] [Request ID: abc] Server Error Uncaught Error: Vault read failed (code=network_error)"
    );

    await expect(handleError(error)).rejects.toThrow();

    expect(sentry.captureError).toHaveBeenCalledOnce();
  });

  it("does not report expected authentication failures", async () => {
    const error = new CLIError(
      "You are not authenticated.",
      ErrorCodes.NOT_AUTHENTICATED
    );

    await expect(handleError(error)).rejects.toThrow("exit:2");

    expect(sentry.captureError).not.toHaveBeenCalled();
    expect(sentry.flushSentry).toHaveBeenCalledOnce();
  });

  it("does not report an expired WorkOS session", async () => {
    const error = Object.assign(new Error("Session expired"), {
      code: "SESSION_EXPIRED",
      statusCode: 401,
    });

    await expect(handleError(error)).rejects.toThrow("exit:2");

    expect(sentry.captureError).not.toHaveBeenCalled();
    expect(sentry.flushSentry).toHaveBeenCalledOnce();
  });
});

describe("isConnectivityError", () => {
  it("treats an offline session refresh as connectivity, so run can serve its cache", () => {
    const error = Object.assign(
      new Error("Session refresh timed out. Try again."),
      {
        code: "SESSION_REFRESH_OFFLINE",
        statusCode: 0,
      }
    );

    expect(isConnectivityError(error)).toBe(true);
  });

  it("does not treat other refresh failures as connectivity", () => {
    const error = Object.assign(
      new Error("Session refresh failed. Try again."),
      {
        code: "SESSION_REFRESH_RETRY",
        statusCode: 0,
      }
    );

    expect(isConnectivityError(error)).toBe(false);
  });
});
