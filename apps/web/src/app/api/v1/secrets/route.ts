import { NextResponse } from "next/server";
import {
  ENVIRONMENT_LIST_TEXT,
  isValidEnvironment,
} from "@convex/lib/environments";
import { ConvexHttpClient } from "convex/browser";
import * as Sentry from "@sentry/nextjs";
import { api } from "@convex/_generated/api";
import { reportApiError } from "@/lib/api-errors";
import { getBearerToken } from "@/lib/public-api";
import { sanitizeConvexError } from "@/lib/error-messages";

/**
 * GET /api/v1/secrets?environment=<env>
 *
 * Machine endpoint for CI/CD (the Envpilot GitHub Action). Authenticates
 * with a Bearer SERVICE TOKEN (`envpk_…`) — no browser session, no WorkOS.
 * The token itself carries the project scope, so no project param exists:
 * a token can never be pointed at a different project than it was minted
 * for. All validation (hashing, lookup, revocation, environment scope,
 * tier gate, rate limit, audit) happens in the Convex action.
 *
 * Listed in proxy.ts unauthenticatedPaths — the middleware must never
 * redirect this route to the WorkOS sign-in page.
 */
export async function GET(request: Request) {
  // Shared helper: the scheme is matched case insensitively, per RFC 7235.
  const token = getBearerToken(request);

  if (!token) {
    return NextResponse.json(
      { error: "Missing Authorization: Bearer <service token>" },
      { status: 401 }
    );
  }

  const { searchParams } = new URL(request.url);
  const environment = searchParams.get("environment");
  if (!environment) {
    return NextResponse.json(
      { error: "Missing required query param: environment" },
      { status: 400 }
    );
  }
  // An unknown name resolved to zero rows and answered 200 with an empty
  // variables array, so the Action reported "pulled 0 variables" and the
  // deploy continued with nothing set.
  if (!isValidEnvironment(environment)) {
    return NextResponse.json(
      {
        error: `Unknown environment "${environment}". Valid environments: ${ENVIRONMENT_LIST_TEXT}.`,
        code: "UNKNOWN_ENVIRONMENT",
      },
      { status: 400 }
    );
  }

  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    // Config failure = every CI pull on this deployment is down. Alert.
    Sentry.captureMessage(
      "cicd-pull: NEXT_PUBLIC_CONVEX_URL is not configured — all secret pulls failing",
      { level: "error", tags: { source: "cicd-pull", failure: "config" } }
    );
    return NextResponse.json(
      { error: "Service is not configured" },
      { status: 503 }
    );
  }

  try {
    const result = await new ConvexHttpClient(convexUrl).action(
      api.features.cicd.pull.pullSecrets,
      { token, environment }
    );
    return NextResponse.json(result);
  } catch (error) {
    // Unwrap ConvexError payloads — prod redacts plain Error messages, so
    // matching on error.message alone turned every denial into a 500.
    const message =
      error instanceof Error ? sanitizeConvexError(error) : "Pull failed";

    // Map the action's error phrases onto proper HTTP statuses without
    // leaking anything beyond what the action already chose to say.
    if (/invalid or revoked/i.test(message)) {
      return NextResponse.json(
        { error: "Invalid or revoked service token" },
        { status: 401 }
      );
    }
    if (/not scoped to/i.test(message)) {
      return NextResponse.json(
        {
          error: `This token is not scoped to the "${environment}" environment`,
        },
        { status: 403 }
      );
    }
    if (/pro plan/i.test(message)) {
      // Pass the action's wording through — it names the gate that actually
      // denied the pull (cicd_service_tokens for legacy tokens, public_api
      // for apiKeys credentials), and rewriting it here pointed users at
      // the wrong feature to fix.
      return NextResponse.json({ error: message }, { status: 403 });
    }
    if (/rate ?limit/i.test(message)) {
      return NextResponse.json(
        { error: "Rate limit exceeded — retry shortly" },
        { status: 429 }
      );
    }

    // The two loud-failure classes from the pull action: both mean a
    // customer's CI pipeline is broken RIGHT NOW — distinct tags so alerts
    // are triageable without log digging. (The 4xx branches above are
    // expected client errors and deliberately never reach Sentry.)
    if (/failed to decrypt/i.test(message)) {
      Sentry.captureException(error, {
        tags: { source: "cicd-pull", failure: "vault-decrypt" },
        extra: { environment },
      });
      return NextResponse.json(
        {
          error:
            "A variable could not be decrypted — pull aborted. Retry; if it persists, re-save the variable in Envpilot.",
        },
        { status: 503 }
      );
    }
    if (/has no stored value/i.test(message)) {
      Sentry.captureException(error, {
        tags: { source: "cicd-pull", failure: "missing-value" },
        extra: { environment },
      });
      // Names the key (never a value) so CI says what to re-save.
      return NextResponse.json({ error: message }, { status: 422 });
    }
    if (/refusing a partial pull/i.test(message)) {
      Sentry.captureException(error, {
        tags: { source: "cicd-pull", failure: "variable-overflow" },
        extra: { environment },
      });
      return NextResponse.json({ error: message }, { status: 422 });
    }

    reportApiError(error, "GET /api/v1/secrets", {
      environment,
      failure: "unknown",
    });
    return NextResponse.json(
      { error: "Failed to fetch secrets" },
      { status: 500 }
    );
  }
}
