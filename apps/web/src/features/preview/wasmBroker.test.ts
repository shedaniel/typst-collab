// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCompilerModule, resetCompilerModuleForTests } from "./wasmBroker";
import { useBoot } from "./bootStore";

(globalThis as { __COMPILER_WASM_BYTES__?: number }).__COMPILER_WASM_BYTES__ = 8;
const wasm = () => new Response(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), { status: 200, headers: { "content-type": "application/wasm" } });
const FAKE = { fake: "module" } as unknown as WebAssembly.Module;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetCompilerModuleForTests();
  vi.stubGlobal("WebAssembly", { ...WebAssembly, compileStreaming: vi.fn(async (r: Response) => { await r.arrayBuffer(); return FAKE; }) });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the compiler is downloaded once per page", () => {
  it("any number of workers asking at the same time share ONE request (the cold-cache race)", async () => {
    fetchMock = vi.fn(() => Promise.resolve(wasm())); vi.stubGlobal("fetch", fetchMock);
    const all = await Promise.all([getCompilerModule(), getCompilerModule(), getCompilerModule(), getCompilerModule()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(all.every((m) => m === FAKE)).toBe(true);
    await getCompilerModule(); expect(fetchMock).toHaveBeenCalledTimes(1); // and later callers get the compiled module without a request
    expect(useBoot.getState().state.steps.compiler.status).toBe("done");
  });
  it("a failed download (ERR_CACHE_WRITE_FAILURE) is retried once, with a cache reload, and the workers just get the module", async () => {
    fetchMock = vi.fn().mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch"))).mockImplementation(() => Promise.resolve(wasm())); vi.stubGlobal("fetch", fetchMock);
    expect(await getCompilerModule()).toBe(FAKE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1]).toMatchObject({ cache: "reload" });
  });
  it("two failures are reported once (the boot panel), and the next ask starts over", async () => {
    fetchMock = vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))); vi.stubGlobal("fetch", fetchMock);
    await expect(getCompilerModule()).rejects.toThrow(/Network error/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useBoot.getState().state.steps.compiler.status).toBe("failed");
    fetchMock.mockImplementation(() => Promise.resolve(wasm()));
    expect(await getCompilerModule()).toBe(FAKE); // the engine's recovery asks again
  });
  it("an HTML page instead of the compiler is not retried (a proxy page will not turn into wasm)", async () => {
    fetchMock = vi.fn(() => Promise.resolve(new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }))); vi.stubGlobal("fetch", fetchMock);
    await expect(getCompilerModule()).rejects.toThrow(/HTML page/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
