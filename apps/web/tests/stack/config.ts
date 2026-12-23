/** Fixed ports, clear of the dev server (3000) and a local Convex (3210). */
export const WORKOS_URL = "http://127.0.0.1:4290";
export const CONVEX_URL = "http://127.0.0.1:4291";
export const CONVEX_SITE_PORT = 4292;
/** Pinned, so a run does not depend on what Convex released this morning. */
export const CONVEX_BACKEND_VERSION = "precompiled-2026-12-21-26984c6";
// localhost, not 127.0.0.1: WorkOS session cookies are set for this host.
export const WEB_URL = "http://localhost:4300";
export const MCP_RESOURCE = `${WEB_URL}/api/mcp`;
export const WORKOS_CLIENT_ID = "client_test";
