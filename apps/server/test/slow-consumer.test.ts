import { afterEach, describe, expect, test } from "bun:test";
import { createConnection, type Socket } from "node:net";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { getFiles } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { makeCore, sleep, until, type TestCore } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });

/** A websocket peer that completes the handshake and then never reads another byte (like a suspended tab or a dead mobile link). */
async function stalledPeer(port: number, path: string): Promise<{ socket: Socket; closed: Promise<void>; bytesRead: () => number }> {
  const socket = createConnection({ host: "localhost", port });
  cleanups.push(() => socket.destroy());
  let bytes = 0;
  const closed = new Promise<void>((r) => socket.once("close", () => r()));
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("connect", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    socket.once("data", (d) => { bytes += d.length; socket.pause(); resolve(); }); // the 101 response (and maybe the first frames), then stop reading
  });
  socket.on("data", (d) => { bytes += d.length; });
  socket.pause();
  return { socket, closed, bytesRead: () => bytes };
}

const noisy = (n: number) => { const b = crypto.getRandomValues(new Uint8Array(n)); return Array.from(b, (x) => String.fromCharCode(33 + (x % 90))).join(""); };

async function setup(env: Record<string, string>) {
  const core: TestCore = await makeCore({ env });
  cleanups.push(() => core.cleanup());
  const server = serve(core.app, 0);
  cleanups.push(() => server.stop(true));
  const projectId = (await core.store.createProject({ name: "slow", templateId: "blank" })).id;
  return { core, server, projectId };
}

describe("slow consumers (WS_MAX_BUFFERED_MB)", () => {
  test("a Yjs peer that stops reading is closed once its backlog passes the cap; healthy peers are unaffected", async () => {
    const { core, server, projectId } = await setup({ WS_MAX_BUFFERED_MB: "1" });
    expect(core.config.runtime.wsMaxBufferedMb).toBe(1);
    const healthyDoc = new Y.Doc();
    const healthy = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, projectId, healthyDoc, { WebSocketPolyfill: WebSocket as never, disableBc: true });
    cleanups.push(() => healthy.destroy());
    await until(() => healthy.synced);
    const stalled = await stalledPeer(server.port, `/ws/yjs/${projectId}`);
    const conns = () => core.store.docs.peek(projectId)?.conns.size ?? 0;
    await until(() => conns() === 2);
    // keep editing server-side: every edit is broadcast to both peers (2 MiB each), the stalled one cannot take it
    let writes = 0;
    while (conns() === 2 && writes < 60) { await core.store.writeText(projectId, "big.typ", noisy(2 * 1024 * 1024)); writes++; await sleep(5); }
    expect(conns()).toBe(1); // the stalled peer is gone ...
    expect(writes).toBeLessThan(60);
    stalled.socket.resume(); // (a paused socket would never report the close)
    await Promise.race([stalled.closed, sleep(6000).then(() => { throw new Error("stalled socket was not terminated"); })]); // ... and its socket with it
    // ... the healthy one kept receiving
    await until(() => (getFiles(healthyDoc).get("big.typ")?.length ?? 0) > 0);
    expect(healthy.wsconnected).toBe(true);
    // a reconnecting peer starts from a clean state
    const again = new Y.Doc();
    const p2 = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, projectId, again, { WebSocketPolyfill: WebSocket as never, disableBc: true });
    cleanups.push(() => p2.destroy());
    await until(() => p2.synced);
    expect(getFiles(again).get("big.typ")!.toString()).toBe(getFiles(healthyDoc).get("big.typ")!.toString());
  }, 60_000);

  test("a peer that reads slowly keeps its connection through a sync bigger than the cap and small broadcasts after it", async () => {
    const { core, server, projectId } = await setup({ WS_MAX_BUFFERED_MB: "1" });
    for (const n of ["a", "b", "c"]) await core.store.writeText(projectId, `${n}.typ`, noisy(1_900_000)); // the initial sync of this project is ~5x the cap
    // a client on a bad link: 64 KiB per 25 ms
    const socket = createConnection({ host: "localhost", port: server.port });
    cleanups.push(() => socket.destroy());
    let got = 0, closedEarly = false;
    socket.on("close", () => { closedEarly = true; });
    socket.on("data", (d) => { got += d.length; socket.pause(); setTimeout(() => socket.resume(), 25); });
    socket.write(`GET /ws/yjs/${projectId} HTTP/1.1\r\nHost: localhost:${server.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await until(() => (core.store.docs.peek(projectId)?.conns.size ?? 0) === 1);
    // sync step 1 (empty state vector) as a masked binary frame: the server answers with the whole document
    const mask = [1, 2, 3, 4], payload = [0, 0, 1, 0];
    socket.write(Buffer.from([0x82, 0x80 | payload.length, ...mask, ...payload.map((b, i) => b ^ mask[i % 4]!)]));
    for (let i = 0; i < 8; i++) { await core.store.writeText(projectId, "small.typ", `edit ${i}\n`); await sleep(40); } // small broadcasts while the sync is still draining
    expect(core.store.docs.peek(projectId)!.conns.size).toBe(1);
    await until(() => got > 5 * 1024 * 1024 || closedEarly, 40_000);
    expect(closedEarly).toBe(false);
    expect(core.store.docs.peek(projectId)!.conns.size).toBe(1);
  }, 60_000);

  test("WS_MAX_BUFFERED_MB=0 turns the cap off", async () => {
    const { core, server, projectId } = await setup({ WS_MAX_BUFFERED_MB: "0" });
    const stalled = await stalledPeer(server.port, `/ws/yjs/${projectId}`);
    await until(() => (core.store.docs.peek(projectId)?.conns.size ?? 0) === 1);
    for (let i = 0; i < 6; i++) await core.store.writeText(projectId, "big.typ", noisy(2 * 1024 * 1024));
    await sleep(200);
    expect(core.store.docs.peek(projectId)!.conns.size).toBe(1); // still (uselessly) connected
    void stalled;
  }, 60_000);

  test("the cap is validated", async () => {
    const { loadRuntimeConfig } = await import("../src/core/runtime-config");
    expect(loadRuntimeConfig({}).wsMaxBufferedMb).toBe(8);
    expect(() => loadRuntimeConfig({ WS_MAX_BUFFERED_MB: "-1" })).toThrow(/WS_MAX_BUFFERED_MB/);
    expect(() => loadRuntimeConfig({ WS_MAX_BUFFERED_MB: "lots" })).toThrow(/WS_MAX_BUFFERED_MB/);
    expect(loadRuntimeConfig({}).maxZipMb).toBe(256);
    expect(() => loadRuntimeConfig({ MAX_ZIP_MB: "0" })).toThrow(/MAX_ZIP_MB/);
  });
});
