import { describe, expect, it } from "vitest";
import { CLIENTS, snippet } from "./tokens";

const URL = "https://t.example/mcp";
describe("connect snippets", () => {
  it("every client has a snippet, with the token or its placeholder in accounts mode and no header without accounts", () => {
    for (const c of CLIENTS) {
      expect(snippet(c.id, URL, "tcp_SECRET", true).code, c.id).toMatch(c.id === "vscode" || c.id === "codex" ? /typst-collab/ : /tcp_SECRET/);
      expect(snippet(c.id, URL, null, true).code, c.id).toMatch(/<your-token>|\$\{input:/);
      expect(snippet(c.id, URL, "tcp_SECRET", false).code, c.id).not.toMatch(/Authorization|tcp_SECRET|TYPST_COLLAB_TOKEN|inputs/);
    }
  });
  it("Codex reads the token from the environment; Antigravity uses serverUrl", () => {
    const codex = snippet("codex", URL, "tcp_SECRET", true).code;
    expect(codex).toContain("export TYPST_COLLAB_TOKEN=tcp_SECRET"); expect(codex).toContain('bearer_token_env_var = "TYPST_COLLAB_TOKEN"'); expect(codex).toContain(`url = "${URL}"`);
    expect(JSON.parse(snippet("antigravity", URL, "tcp_SECRET", true).code)).toEqual({ mcpServers: { "typst-collab": { serverUrl: URL, headers: { Authorization: "Bearer tcp_SECRET" } } } });
    expect(snippet("gemini-cli", URL, "tcp_SECRET", true).code).toBe(`gemini mcp add --transport http --header "Authorization: Bearer tcp_SECRET" typst-collab ${URL}`);
  });
});
