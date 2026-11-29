import { describe, expect, test } from "bun:test";
import { FrameDecoder, FrameError, encodeFrame } from "./framing";

describe("framing", () => {
  test("encodes UTF-8 byte lengths", () => {
    const frame = encodeFrame('{"t":"日本é"}');
    expect(frame.toString("utf8")).toBe(`Content-Length: ${Buffer.byteLength('{"t":"日本é"}')}\r\n\r\n{"t":"日本é"}`);
  });

  test("reassembles frames split at arbitrary byte boundaries", () => {
    const msgs = ['{"a":1}', '{"text":"日本語😀"}', "{}"];
    const wire = Buffer.concat(msgs.map(encodeFrame));
    for (const size of [1, 2, 3, 7, 50, wire.length]) {
      const dec = new FrameDecoder(1 << 20);
      const out: string[] = [];
      for (let i = 0; i < wire.length; i += size) out.push(...dec.push(wire.subarray(i, i + size)));
      expect(out).toEqual(msgs);
    }
  });

  test("tolerates extra headers and rejects oversize or malformed input", () => {
    const dec = new FrameDecoder(100);
    expect(dec.push(Buffer.from("Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}"))).toEqual(["{}"]);
    expect(() => dec.push(Buffer.from("Content-Length: 101\r\n\r\n"))).toThrow(FrameError);
    expect(() => new FrameDecoder(100).push(Buffer.from("X: 1\r\n\r\n"))).toThrow(FrameError);
    expect(() => new FrameDecoder(100).push(Buffer.alloc(9000, 65))).toThrow(FrameError);
  });
});
