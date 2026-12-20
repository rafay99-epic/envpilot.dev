import {
  metadataCorsOptionsRequestHandler,
  protectedResourceHandler,
} from "mcp-handler";
import { mcpOAuthConfig } from "@/lib/mcp/auth";

export function GET(req: Request): Response {
  const config = mcpOAuthConfig();
  if (!config) {
    // 503, not 404: /api/mcp's 401 challenge points clients here, so a 404
    // left them stuck on "needs authentication" with no way forward.
    return new Response(
      JSON.stringify({
        error: "mcp_not_configured",
        error_description:
          "This deployment is missing MCP_OAUTH_ISSUER and/or MCP_OAUTH_RESOURCE, so OAuth sign-in cannot be advertised.",
      }),
      {
        status: 503,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        },
      }
    );
  }
  return protectedResourceHandler({
    authServerUrls: [config.issuer],
    resourceUrl: config.resource,
  })(req);
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
