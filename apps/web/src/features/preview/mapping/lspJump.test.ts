import { describe, expect, test } from "vitest";
import { latestOnly } from "./lspJump";

describe("latestOnly", () => {
  test("one request on the wire; queued calls are replaced by newer ones", async () => {
    const sent: number[] = [];
    const resolvers: ((v: string) => void)[] = [];
    const req = latestOnly((n: number) => { sent.push(n); return new Promise<string>((r) => resolvers.push(r)); }, "superseded");
    const a = req(1), b = req(2), c = req(3);
    expect(sent).toEqual([1]);
    expect(await b).toBe("superseded");
    resolvers[0]!("one");
    expect(await a).toBe("one");
    await Promise.resolve();
    expect(sent).toEqual([1, 3]);
    resolvers[1]!("three");
    expect(await c).toBe("three");
    expect(sent).toEqual([1, 3]);
  });
});
