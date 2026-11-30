import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DetectorError, verdictFor } from "./types";
import { createZeroGpt, parseZeroGptResponse } from "./zerogpt";

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const mixedInput = fx("zerogpt-mixed-input.txt");
const NOW = new Date("2026-01-01T00:00:00Z");

describe("parseZeroGptResponse (real captured shapes)", () => {
  test("a response where everything is flagged", () => {
    const r = parseZeroGptResponse(JSON.parse(fx("zerogpt-mixed.json")), mixedInput.length, mixedInput, NOW);
    expect(r).toMatchObject({ provider: "zerogpt", aiPercent: 100, verdict: "ai", words: 185, aiWords: 185, checkedChars: mixedInput.length, at: "2026-01-01T00:00:00.000Z" });
    expect(r.feedback).toBe("Your Text is AI/GPT Generated");
    expect(r.flaggedSentences).toHaveLength(11);
    expect(r.flaggedSentences[0]).toStartWith("ok so my cousin Pim");
    // a flagged entry may span two sentences ("... industries. Anyway."): it is still an exact substring of the (whitespace-normalised) input
    const flat = mixedInput.replace(/\s+/g, " ");
    for (const s of r.flaggedSentences) expect(flat).toContain(s);
  });

  test("a human answer", () => {
    const r = parseZeroGptResponse(JSON.parse(fx("zerogpt-human.json")), 800, "x ".repeat(142), NOW);
    expect(r).toMatchObject({ aiPercent: 0, verdict: "human", words: 142, aiWords: 0, flaggedSentences: [] });
    expect(r.feedback).toBe("Your Text is Human Written");
  });

  test("tolerates missing fields and the documented alternative names", () => {
    expect(parseZeroGptResponse({ success: true, data: { is_gpt_generated: "42.46" } }, 10, "one two three", NOW)).toMatchObject({ aiPercent: 42.5, verdict: "mixed", words: 3, aiWords: 1, flaggedSentences: [] });
    expect(parseZeroGptResponse({ data: { is_human_written: 90 } }, 10, "a b", NOW).aiPercent).toBe(10);
    expect(parseZeroGptResponse({ data: { isHuman: 100 } }, 10, "a b", NOW).verdict).toBe("human");
  });

  test("clamps and sanitises untrusted values; ignores everything it does not know", () => {
    const r = parseZeroGptResponse({ data: { fakePercentage: 250, textWords: 10, aiWords: 99, h: ["  fine\u0000 one  ", "fine one", 7, null, "x".repeat(5000), ""], feedback: "<b>hi</b>\n".repeat(100), extra: { evil: true } } }, 5, "", NOW);
    expect(r.aiPercent).toBe(100);
    expect(r.aiWords).toBe(10);
    expect(r.flaggedSentences).toHaveLength(2);
    expect(r.flaggedSentences[0]).toBe("fine one");
    expect(r.flaggedSentences[1]!.length).toBe(1000);
    expect(r.feedback!.length).toBeLessThanOrEqual(300);
    expect(Object.keys(r).sort()).toEqual(["aiPercent", "aiWords", "at", "checkedChars", "feedback", "flaggedSentences", "provider", "verdict", "words"]);
  });

  test("caps the number of flagged sentences", () => {
    const h = Array.from({ length: 1000 }, (_, i) => `sentence number ${i}.`);
    expect(parseZeroGptResponse({ data: { fakePercentage: 80, h } }, 1, "", NOW).flaggedSentences).toHaveLength(300);
  });

  test("garbage is a bad_response, an explicit refusal is rejected", () => {
    for (const bad of [null, "text", [], { data: {} }, { data: { fakePercentage: "lots" } }, { success: true }]) {
      expect(() => parseZeroGptResponse(bad, 1, "", NOW)).toThrow(DetectorError);
    }
    try { parseZeroGptResponse({ success: false, code: 400, message: "secret upstream words" }, 1, "", NOW); } catch (e) { expect((e as DetectorError).kind).toBe("rejected"); expect((e as Error).message).not.toContain("secret"); }
    try { parseZeroGptResponse({ success: false, code: 429 }, 1, "", NOW); } catch (e) { expect((e as DetectorError).kind).toBe("rate_limited"); }
  });

  test("verdict thresholds", () => {
    expect([0, 19.9, 20, 59.9, 60, 100].map(verdictFor)).toEqual(["human", "human", "mixed", "mixed", "ai", "ai"]);
  });
});

describe("zerogpt request", () => {
  const ok = () => new Response(fx("zerogpt-human.json"), { headers: { "content-type": "application/json" } });
  test("keyless: browser-like headers, fixed URL, no redirects, JSON body", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const d = createZeroGpt({ apiKey: null, fetch: async (url, init) => { seen = { url, init }; return ok(); } });
    expect(d.official).toBe(false);
    await d.check("hello world", new AbortController().signal);
    const h = seen!.init.headers as Record<string, string>;
    expect(seen!.url).toBe("https://api.zerogpt.com/api/detect/detectText");
    expect(h.origin).toBe("https://www.zerogpt.com");
    expect(h.referer).toBe("https://www.zerogpt.com/");
    expect(h["user-agent"]).toContain("Mozilla/5.0");
    expect(h.ApiKey).toBeUndefined();
    expect(seen!.init.redirect).toBe("error");
    expect(JSON.parse(seen!.init.body as string)).toEqual({ input_text: "hello world" });
  });

  test("with a key: ApiKey header and no browser impersonation", async () => {
    let h: Record<string, string> = {};
    const d = createZeroGpt({ apiKey: "k-123", fetch: async (_u, init) => { h = init.headers as Record<string, string>; return ok(); } });
    expect(d.official).toBe(true);
    await d.check("hello world", new AbortController().signal);
    expect(h.ApiKey).toBe("k-123");
    expect(h.origin).toBeUndefined();
    expect(h.referer).toBeUndefined();
  });

  test("an oversized answer is refused", async () => {
    const d = createZeroGpt({ apiKey: null, fetch: async () => new Response("x".repeat(1024 * 1024 + 10)) });
    await expect(d.check("t", new AbortController().signal)).rejects.toMatchObject({ kind: "bad_response" });
  });
});
