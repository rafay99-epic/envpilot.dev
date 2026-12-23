/**
 * Whether an MCP request asks for the tool list. Only that answer depends on
 * the role, so only that request pays for looking the role up. Older clients
 * send several messages as an array.
 */
export async function asksForToolList(request: Request): Promise<boolean> {
  if (request.method !== "POST") return false;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return (Array.isArray(body) ? body : [body]).some(
    (message: unknown) =>
      typeof message === "object" &&
      message !== null &&
      "method" in message &&
      message.method === "tools/list"
  );
}
