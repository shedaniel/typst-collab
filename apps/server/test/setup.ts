import { setDefaultTimeout } from "bun:test";

// Loaded through bunfig.toml for every `bun test` run in this package. CPU-starved machines (CI, parallel agents, heavy load) make
// websocket round trips, argon2 and `typst` compiles take seconds; a real hang still fails after 30 s.
setDefaultTimeout(30_000);
