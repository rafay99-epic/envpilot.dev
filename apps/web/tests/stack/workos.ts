import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

import { WORKOS_CLIENT_ID, WORKOS_URL } from "./config";

/**
 * A stand-in for WorkOS that lives in memory: sign-in, user profiles, MCP
 * access tokens and the vault. Anyone can sign in as anyone, so it only ever
 * listens on 127.0.0.1.
 *
 * People need no registration: an id reads `user_<name>_<group>`, and the
 * profile is made from it.
 */

type Secret = { id: string; name: string; value: string; version: number };

export type StackControls = {
  ready: () => boolean;
  /** Puts a signed-in person on the pro plan. */
  makePro: (email: string) => Promise<void>;
};

function profile(id: string) {
  const [, name = "someone", group = "test"] = id.split("_");
  const at = "2026-01-01T00:00:00.000Z";
  return {
    object: "user",
    id,
    email: `${name}-${group}@example.com`,
    first_name: name[0].toUpperCase() + name.slice(1),
    last_name: "Tester",
    email_verified: true,
    profile_picture_url: null,
    last_sign_in_at: at,
    external_id: null,
    metadata: {},
    created_at: at,
    updated_at: at,
  };
}

async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  return req.headers["content-type"]?.includes("json")
    ? JSON.parse(raw)
    : Object.fromEntries(new URLSearchParams(raw));
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function redirect(res: ServerResponse, to: string): void {
  res.writeHead(302, { Location: to });
  res.end();
}

export async function startWorkos(controls: StackControls): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwks = {
    keys: [{ ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" }],
  };
  const secrets = new Map<string, Secret>();

  const sign = (sub: string, issuer: string, audience?: string) => {
    const jwt = new SignJWT({ sid: `session_${randomUUID()}` })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(sub)
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime("12h");
    return (audience ? jwt.setAudience(audience) : jwt).sign(privateKey);
  };
  const sessionToken = (sub: string) =>
    sign(sub, `${WORKOS_URL}/user_management/${WORKOS_CLIENT_ID}`);

  async function vault(
    req: IncomingMessage,
    res: ServerResponse,
    rest: string
  ): Promise<void> {
    const describe = (secret: Secret) => ({
      id: secret.id,
      name: secret.name,
      value: secret.value,
      metadata: { version_id: `v${secret.version}`, key_id: "key" },
    });
    if (req.method === "POST") {
      const { name, value } = await readBody(req);
      if ([...secrets.values()].some((s) => s.name === name)) {
        return send(res, 409, { error: "Item already exists" });
      }
      const secret = { id: `secret_${randomUUID()}`, name, value, version: 1 };
      secrets.set(secret.id, secret);
      return send(res, 201, describe(secret));
    }
    const byName = rest.startsWith("name/") ? rest.slice(5) : null;
    const secret = byName
      ? [...secrets.values()].find((s) => s.name === byName)
      : secrets.get(rest);
    if (!secret) return send(res, 404, { error: "Not found" });
    if (req.method === "DELETE") {
      secrets.delete(secret.id);
      return send(res, 204);
    }
    if (req.method === "PUT") {
      secret.value = (await readBody(req)).value;
      secret.version += 1;
    }
    return send(res, 200, describe(secret));
  }

  /** The hosted sign-in page: type who you are, no password. */
  function signInPage(res: ServerResponse, url: URL): void {
    const fields = ["redirect_uri", "state"]
      .map((name) => {
        const value = (url.searchParams.get(name) ?? "")
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;");
        return `<input type="hidden" name="${name}" value="${value}">`;
      })
      .join("");
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><title>Test sign-in</title>
      <body style="background:#000;color:#fff;font:16px system-ui;padding:48px">
      <h1>Test sign-in</h1>
      <form action="/test/sign-in">${fields}
        <label>User id <input name="user" size="40" autofocus></label>
        <button>Sign in</button>
      </form>`);
  }

  async function handle(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url ?? "/", WORKOS_URL);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/test/ready") {
      return send(res, controls.ready() ? 200 : 503);
    }
    if (pathname === "/test/token") {
      const { user, resource } = await readBody(req);
      return send(res, 200, {
        token: resource
          ? await sign(user, WORKOS_URL, resource)
          : await sessionToken(user),
      });
    }
    if (pathname === "/test/pro") {
      await controls.makePro((await readBody(req)).email);
      return send(res, 200, {});
    }
    if (pathname === "/test/sign-in") {
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", url.searchParams.get("user") ?? "");
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      return redirect(res, back.href);
    }

    if (pathname.startsWith("/sso/jwks/") || pathname === "/oauth2/jwks") {
      return send(res, 200, jwks);
    }
    if (pathname.startsWith("/vault/v1/kv")) {
      return vault(req, res, pathname.slice("/vault/v1/kv/".length));
    }
    if (pathname === "/user_management/authorize") return signInPage(res, url);
    if (pathname === "/user_management/authenticate") {
      const body = await readBody(req);
      const user = body.code ?? body.refresh_token;
      return send(res, 200, {
        user: profile(user),
        organization_id: null,
        access_token: await sessionToken(user),
        refresh_token: user,
        authentication_method: "Password",
      });
    }
    if (pathname === "/user_management/sessions/logout") {
      return redirect(res, url.searchParams.get("return_to") ?? "/");
    }
    if (pathname === "/user_management/sessions/revoke") {
      return send(res, 200, {});
    }
    const person = pathname.match(/^\/user_management\/users\/([^/]+)$/);
    if (person) return send(res, 200, profile(person[1]));

    console.error(`[fake workos] no answer for ${req.method} ${pathname}`);
    return send(res, 404, { error: "Not faked" });
  }

  const { hostname, port } = new URL(WORKOS_URL);
  createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error("[fake workos]", error);
      send(res, 500, { error: "Fake WorkOS failed" });
    });
  }).listen(Number(port), hostname);
}
