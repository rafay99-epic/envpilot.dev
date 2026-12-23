import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { APP_VERSIONS } from "@/lib/versions";
import { MCP_RESOURCE_METADATA_PATH, verifyMcpToken } from "@/lib/mcp/auth";
import { createLogger } from "@/lib/logger";
import { mcpBackend } from "@/lib/mcp/backend";
import { asksForToolList } from "@/lib/mcp/list-request";
import { toolsFor } from "@/lib/mcp/tool-access";
import { registerMcpTools } from "@/lib/mcp/tools";

const log = createLogger("mcp");

/**
 * Remote MCP server. Clients sign in with WorkOS AuthKit (OAuth); the access
 * token is verified here for the 401 challenge and again inside every Convex
 * action before any data is read. API keys are not accepted.
 *
 * Stateless Streamable HTTP (mcp-handler 1.1.0 / SDK 1.29.0): no
 * `sessionIdGenerator`, no `redisUrl`.
 */

export const maxDuration = 300;

/**
 * One handler per request, because the tool list depends on who is asking: a
 * role sees the tools it can use. Calls skip the lookup. The Convex action
 * behind each tool checks the role anyway, and says why when it refuses.
 */
const roleAwareHandler = async (request: Request): Promise<Response> => {
  let visible: ReadonlySet<string> | undefined;
  if (await asksForToolList(request)) {
    try {
      const token = request.auth?.token;
      if (!token) throw new Error("Missing token");
      visible = toolsFor(await mcpBackend(token).toolAccess());
    } catch (error) {
      log.error("tool_access_failed", {
        reason: error instanceof Error ? error.message : "unknown",
      });
      // Never guess at a list: clients keep it for the whole session.
      return new Response("Could not load your tools. Try again.", {
        status: 503,
        headers: { "Retry-After": "5" },
      });
    }
  }
  return createMcpHandler(
    (server) => registerMcpTools(server, visible),
    { serverInfo: { name: "envpilot", version: APP_VERSIONS.web } },
    { basePath: "/api", maxDuration, disableSse: true }
  )(request);
};

const handler = withMcpAuth(roleAwareHandler, verifyMcpToken, {
  required: true,
  resourceMetadataPath: MCP_RESOURCE_METADATA_PATH,
});

export { handler as GET, handler as POST, handler as DELETE };
