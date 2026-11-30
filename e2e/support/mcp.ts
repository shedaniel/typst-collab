/** An MCP client (the official SDK) talking to the server over Streamable HTTP with a Bearer token. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export async function connectMcp(baseURL: string, token: string | null, opts: { name?: string } = {}): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", baseURL), {
    requestInit: { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Origin: new URL(baseURL).origin } },
  });
  const client = new Client({ name: opts.name ?? "e2e-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

export const toolText = (r: unknown): string => {
  const c = (r as { content?: { type: string; text?: string }[] }).content ?? [];
  return c.filter((x) => x.type === "text").map((x) => x.text ?? "").join("\n");
};
