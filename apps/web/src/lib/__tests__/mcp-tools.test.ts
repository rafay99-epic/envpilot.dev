import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CAPABILITY_KEYS } from "@convex/lib/capabilities";
import {
  hasCapability,
  SEEDED_CUSTOM_PROFILES,
  SYSTEM_PROFILES,
  type RoleProfile,
} from "@convex/lib/roleProfiles";

import { POST } from "@/app/api/mcp/route";
import { TOOL_ACCESS, toolsFor, type McpToolName } from "@/lib/mcp/tool-access";
import { registerMcpTools } from "@/lib/mcp/tools";

const { toolAccess } = vi.hoisted(() => ({
  toolAccess: vi.fn<() => Promise<string[]>>(),
}));

vi.mock("@/lib/mcp/auth", () => ({
  MCP_RESOURCE_METADATA_PATH: "/.well-known/oauth-protected-resource/api/mcp",
  verifyMcpToken: async (_req: Request, token?: string) =>
    token ? { token, clientId: "test", scopes: [] } : undefined,
}));
vi.mock("@/lib/mcp/backend", () => ({
  mcpBackend: () => ({
    toolAccess,
    listOrganizations: async () => [],
  }),
}));

type Registered = {
  title?: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
};

function registeredTools(): Map<string, Registered> {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerMcpTools(server);
  return new Map(
    Object.entries(server["_registeredTools"] as Record<string, Registered>)
  );
}

const BEHAVIOR_INSTRUCTIONS =
  /\b(tell the user|do not|don't|never echo|you must|always call|start here)\b/i;

describe("MCP tool definitions", () => {
  it("meet the connector review rules", () => {
    for (const [name, tool] of registeredTools()) {
      expect(name.length, name).toBeLessThanOrEqual(64);
      expect(tool.title, name).toBeTruthy();
      const hints = tool.annotations ?? {};
      expect(
        hints.readOnlyHint === true || hints.destructiveHint === true,
        name
      ).toBe(true);
      expect(tool.description ?? "", name).not.toMatch(BEHAVIOR_INSTRUCTIONS);
    }
  });

  it("gives every registered tool an access rule, and no rule a missing tool", () => {
    expect([...registeredTools().keys()].sort()).toEqual(
      Object.keys(TOOL_ACCESS).sort()
    );
  });

  it("never offers approving requests, emptying the trash or deleting a project", () => {
    for (const name of registeredTools().keys()) {
      expect(name).not.toMatch(/approve|review|purge|empty|delete_project/);
    }
  });
});

function toolsForRole(profile: Pick<RoleProfile, "capabilities">) {
  return toolsFor(CAPABILITY_KEYS.filter((key) => hasCapability(profile, key)));
}

const WRITE_TOOLS = Object.entries(TOOL_ACCESS).flatMap(([name, needs]) =>
  needs === "everyone" ? [] : [name]
);

describe("MCP tools by role", () => {
  it("shows an owner every tool", () => {
    expect([...toolsForRole(SYSTEM_PROFILES.owner)].sort()).toEqual(
      Object.keys(TOOL_ACCESS).sort()
    );
  });

  it("shows a project manager every tool", () => {
    expect([...toolsForRole(SYSTEM_PROFILES.project_manager)].sort()).toEqual(
      Object.keys(TOOL_ACCESS).sort()
    );
  });

  it("shows a team lead everything except creating and editing projects", () => {
    const tools = toolsForRole(SYSTEM_PROFILES.team_lead);
    expect(
      Object.keys(TOOL_ACCESS).filter((name) => !tools.has(name as McpToolName))
    ).toEqual(["envpilot_create_project", "envpilot_update_project"]);
  });

  it("shows a developer adding and granted edits, not deleting or publishing", () => {
    const tools = toolsForRole(SYSTEM_PROFILES.developer);
    expect(
      WRITE_TOOLS.filter((name) => !tools.has(name as McpToolName))
    ).toEqual([
      "envpilot_create_project",
      "envpilot_update_project",
      "envpilot_delete_variables",
      "envpilot_delete_file",
      "envpilot_delete_account",
      "envpilot_publish_doc",
      "envpilot_unpublish_doc",
    ]);
  });

  it("shows a viewer reading only", () => {
    const tools = toolsForRole(SEEDED_CUSTOM_PROFILES.viewer);
    expect(
      WRITE_TOOLS.filter((name) => tools.has(name as McpToolName))
    ).toEqual([]);
    expect(tools.has("envpilot_get_variables")).toBe(true);
  });

  it("follows capabilities, so a custom role needs no code change", () => {
    const tools = toolsFor(["project.files.delete"]);
    expect(tools.has("envpilot_delete_file")).toBe(true);
    expect(tools.has("envpilot_delete_variables")).toBe(false);
  });
});

describe("the MCP route", () => {
  const post = (body: unknown) =>
    POST(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer test",
        },
        body: JSON.stringify(body),
      })
    );
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

  async function listedTools(): Promise<string[]> {
    const text = await (await post(list)).text();
    const json = text.match(/\{.*\}/s)?.[0] ?? "";
    const message = JSON.parse(json) as {
      result: { tools: { name: string }[] };
    };
    return message.result.tools.map((tool) => tool.name).sort();
  }

  it("lists only what each caller's role allows, request by request", async () => {
    toolAccess.mockResolvedValueOnce(["project.files.delete"]);
    const first = await listedTools();
    toolAccess.mockResolvedValueOnce([]);
    const second = await listedTools();
    expect(first).toContain("envpilot_delete_file");
    expect(second).not.toContain("envpilot_delete_file");
    expect(second).toEqual([...toolsFor([])].sort());
  });

  it("fails instead of listing a guess when the role cannot be read", async () => {
    toolAccess.mockRejectedValueOnce(new Error("offline"));
    expect((await post(list)).status).toBe(503);
  });

  it("does not look the role up for anything but the list", async () => {
    toolAccess.mockClear();
    await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "envpilot_list_organizations", arguments: {} },
    });
    expect(toolAccess).not.toHaveBeenCalled();
  });
});
