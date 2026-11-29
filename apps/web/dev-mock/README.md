# dev-mock (throwaway)

A tiny in-memory stand-in for `apps/server`, used ONLY while the real server was not runnable.
It implements the REST + `/ws/yjs/:id` contract from `docs/ARCHITECTURE.md` (no LSP, no MCP).
Run with `bun run apps/web/dev-mock/server.ts` (port 3000). Not part of the build or typecheck.
