import * as vscode from "vscode";
import {
  NodeClient,
  Scope,
  defaultStackParser,
  eventFiltersIntegration,
  makeNodeTransport,
} from "@sentry/node";

declare const __EXTENSION_SENTRY_DSN__: string;
declare const __EXTENSION_VERSION__: string;

type ClientOptions = ConstructorParameters<typeof NodeClient>[0];

let client: NodeClient | null = null;
const scope = new Scope();

export function scrubHomePath(text: string): string {
  return text
    .replace(/\/(?:Users|home)\/[^/\s"']+/g, "/~")
    .replace(/[A-Z]:\\Users\\[^\\\s"']+/gi, "C:\\~");
}

export function createClient(
  dsn: string,
  transport: ClientOptions["transport"] = makeNodeTransport
): NodeClient {
  return new NodeClient({
    dsn,
    transport,
    stackParser: defaultStackParser,
    integrations: [eventFiltersIntegration()],
    includeServerName: false,
    environment: "vscode-extension",
    release:
      typeof __EXTENSION_VERSION__ !== "undefined"
        ? __EXTENSION_VERSION__
        : "0.0.0",
    tracesSampleRate: 0,
    ignoreErrors: [
      /^Canceled$/,
      "Channel has been closed",
      "fetch failed",
      "Could not reach WorkOS",
      "Client network socket disconnected",
      /\b(ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\b/,
      "You are not signed in.",
      "TransientAuthError",
    ],
    beforeSend(event) {
      for (const exc of event.exception?.values ?? []) {
        if (exc.value) exc.value = scrubHomePath(exc.value);
        for (const frame of exc.stacktrace?.frames ?? []) {
          if (frame.filename) frame.filename = scrubHomePath(frame.filename);
          if (frame.abs_path) frame.abs_path = scrubHomePath(frame.abs_path);
        }
      }
      return event;
    },
  });
}

export function initSentry(): void {
  const dsn =
    typeof __EXTENSION_SENTRY_DSN__ !== "undefined"
      ? __EXTENSION_SENTRY_DSN__
      : "";
  if (client || !dsn || !vscode.env.isTelemetryEnabled) return;

  client = createClient(dsn);
  client.init();
  scope.setClient(client);
  scope.setTag("surface", "extension");
}

export function captureError(
  error: unknown,
  context?: Record<string, unknown>
): void {
  client?.captureException(
    error,
    { captureContext: { extra: context } },
    scope
  );
}

export function setSentryUser(userId: string): void {
  if (client) scope.setUser({ id: userId });
}

export function clearSentryUser(): void {
  scope.setUser(null);
}

export async function closeSentry(): Promise<void> {
  const closing = client;
  client = null;
  await closing?.close(2000);
}
