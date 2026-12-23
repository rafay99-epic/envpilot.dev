import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { api } from "@convex/_generated/api";

import { MCP_RESOURCE } from "../stack/config";
import { MEMBERS, createWorld, tokenFor, type Person } from "../world";

/** An agent signed in as this person, speaking MCP like any other client. */
async function agentFor(person: Person) {
  const token = await tokenFor(person.workosId, MCP_RESOURCE);
  const client = new Client({ name: "tests", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_RESOURCE), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  return {
    tools: async () => (await client.listTools()).tools.map((t) => t.name),
    /** The tool's answer, or the reason it gave for refusing. */
    call: async (tool: string, args: Record<string, unknown>) => {
      const { content, isError } = await client.callTool({
        name: `envpilot_${tool}`,
        arguments: args,
      });
      const [first] = content as Array<{ text: string }>;
      return isError
        ? { refused: first.text }
        : (JSON.parse(first.text) as Record<string, unknown>);
    },
  };
}

test("each role gets its own tools", async () => {
  const world = await createWorld();
  const tools = Object.fromEntries(
    await Promise.all(
      MEMBERS.map(async (name) => [
        name,
        await (await agentFor(world[name])).tools(),
      ])
    )
  ) as Record<(typeof MEMBERS)[number], string[]>;

  expect(tools.pm).toEqual(tools.owner);
  expect(tools.owner).toContain("envpilot_create_project");
  expect(tools.lead).not.toContain("envpilot_create_project");
  expect(tools.lead).toContain("envpilot_delete_variables");
  expect(tools.editor).toContain("envpilot_delete_variables");
  expect(tools.dev).toContain("envpilot_set_variables");
  expect(tools.dev).not.toContain("envpilot_delete_variables");
  expect(
    tools.viewer.filter((name) => !/_(list|get|search)/.test(name))
  ).toEqual([]);
});

test("an agent uploads, updates, deletes and restores variables", async () => {
  const world = await createWorld();
  const agent = await agentFor(world.lead);
  const where = { project: world.projectSlug, environment: "development" };

  expect(
    await agent.call("set_variables", {
      ...where,
      variables: [
        { key: "ONE", value: "1" },
        { key: "TWO", value: "2" },
      ],
    })
  ).toMatchObject({ created: ["ONE", "TWO"] });
  expect(
    await agent.call("set_variables", {
      ...where,
      variables: [
        { key: "ONE", value: "1" },
        { key: "TWO", value: "changed" },
      ],
    })
  ).toMatchObject({ unchanged: ["ONE"], updated: ["TWO"] });
  expect(
    await agent.call("delete_variables", { ...where, keys: ["TWO"] })
  ).toMatchObject({ variables: [{ key: "TWO", status: "trashed" }] });

  const trash = await agent.call("list_trash", { project: world.projectSlug });
  const [item] = trash.items as Array<{ id: string; type: string }>;
  expect(
    await agent.call("restore", {
      project: world.projectSlug,
      type: item.type,
      id: item.id,
    })
  ).toMatchObject({ status: "restored" });
  expect(
    await agent.call("get_variable", { ...where, key: "TWO" })
  ).toMatchObject({ variable: { value: "changed" } });
});

test("a tool hidden from a role still refuses when it is called", async () => {
  const world = await createWorld();
  await world.owner.convex.action(
    api.features.variables.values.createWithValue,
    {
      projectId: world.projectId,
      key: "KEEP",
      value: "1",
      environments: ["development"],
    }
  );
  const remove = {
    project: world.projectSlug,
    environment: "development",
    keys: ["KEEP"],
  };
  for (const name of ["dev", "viewer", "colleague", "stranger"] as const) {
    const agent = await agentFor(world[name]);
    expect(await agent.call("delete_variables", remove), name).toHaveProperty(
      "refused"
    );
  }
  const owner = await agentFor(world.owner);
  expect(
    await owner.call("get_variable", { ...remove, key: "KEEP" })
  ).toMatchObject({ variable: { value: "1" } });
});

test("an agent's change to protected production becomes a request", async () => {
  const world = await createWorld();
  await world.owner.convex.mutation(
    api.features.projects.protection.setProtection,
    { projectId: world.projectId, environments: ["production"] }
  );
  // The owner too: over MCP nobody skips the second person.
  const agent = await agentFor(world.owner);
  const change = {
    project: world.projectSlug,
    environment: "production",
    variables: [{ key: "LIVE", value: "1" }],
  };
  expect(await agent.call("set_variables", change)).toMatchObject({
    created: [],
    proposed: [{ key: "LIVE" }],
  });
  expect(await agent.call("set_variables", change)).toMatchObject({
    proposed: [],
    refused: [{ key: "LIVE" }],
  });
});

test("the server refuses a call without a WorkOS sign-in", async ({
  request,
}) => {
  for (const headers of [
    undefined,
    { Authorization: `Bearer envpk_${"0".repeat(40)}` },
  ]) {
    const response = await request.post(MCP_RESOURCE, {
      headers: { Accept: "application/json, text/event-stream", ...headers },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(response.status()).toBe(401);
    expect(response.headers()["www-authenticate"]).toContain(
      "resource_metadata="
    );
  }
});
