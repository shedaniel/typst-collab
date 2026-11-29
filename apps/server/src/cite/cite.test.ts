import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { createCiteService, type FetchFn } from "./index";
import { bibKeys, citeKey, classify, escapeBibtex, parseArxiv, parseCrossref, parseOpenLibrary, splitName, toResult, uniqueKey } from "./parse";

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "cite-test-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("classify", () => {
  test("DOIs", () => {
    expect(classify("10.1038/nature14539")).toEqual({ type: "doi", id: "10.1038/nature14539" });
    expect(classify(" doi:10.1145/3292500.3330701 ")).toEqual({ type: "doi", id: "10.1145/3292500.3330701" });
    expect(classify("https://doi.org/10.1002/(SICI)1097-4571(199806)49:8%3C693::AID-ASI4%3E3.0.CO;2-0")).toEqual({ type: "doi", id: "10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-0" });
  });
  test("arXiv", () => {
    expect(classify("1706.03762")).toEqual({ type: "arxiv", id: "1706.03762" });
    expect(classify("arXiv:1706.03762v5")).toEqual({ type: "arxiv", id: "1706.03762v5" });
    expect(classify("https://arxiv.org/abs/1706.03762")).toEqual({ type: "arxiv", id: "1706.03762" });
    expect(classify("https://arxiv.org/pdf/2101.00001v2.pdf")).toEqual({ type: "arxiv", id: "2101.00001v2" });
    expect(classify("hep-th/9901001")).toEqual({ type: "arxiv", id: "hep-th/9901001" });
    expect(classify("https://doi.org/10.48550/arXiv.1706.03762")).toEqual({ type: "arxiv", id: "1706.03762" });
  });
  test("ISBNs (with check digit)", () => {
    expect(classify("978-0-262-03384-8")).toEqual({ type: "isbn", id: "9780262033848" });
    expect(classify("ISBN 0-262-03384-4")).toEqual({ type: "isbn", id: "0262033844" });
    expect(() => classify("978-0-262-03384-9")).toThrow("check digit");
  });
  test("rejects everything else (no arbitrary hosts: no SSRF)", () => {
    for (const bad of ["", "hello world", "http://169.254.169.254/latest/meta-data", "https://evil.example/10.1000/x", "https://doi.org.evil.com/10.1/x", "10.1/x", "x".repeat(400)]) {
      expect(() => classify(bad)).toThrow(ValidationError);
    }
  });
});

describe("parsers (recorded fixtures)", () => {
  test("Crossref journal article", () => {
    const r = toResult(parseCrossref(JSON.parse(fx("crossref-journal.json"))));
    expect(r).toMatchObject({ key: "lecun2015deep", title: "Deep learning", authors: ["Yann LeCun", "Yoshua Bengio", "Geoffrey Hinton"], year: 2015, source: "crossref" });
    expect(r.bibtex).toBe(
      "@article{lecun2015deep,\n" +
      "  title     = {Deep learning},\n" +
      "  author    = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey},\n" +
      "  journal   = {Nature},\n" +
      "  year      = {2015},\n" +
      "  volume    = {521},\n" +
      "  number    = {7553},\n" +
      "  pages     = {436--444},\n" +
      "  publisher = {Springer Science and Business Media LLC},\n" +
      "  doi       = {10.1038/nature14539}\n" +
      "}\n",
    );
  });

  test("Crossref proceedings paper: HTML entities decoded and re-escaped for BibTeX", () => {
    const r = toResult(parseCrossref(JSON.parse(fx("crossref-proceedings.json"))));
    expect(r.key).toBe("akiba2019optuna");
    expect(r.bibtex).toStartWith("@inproceedings{akiba2019optuna,");
    expect(r.bibtex).toContain("booktitle = {Proceedings of the 25th ACM SIGKDD International Conference on Knowledge Discovery \\& Data Mining}");
    expect(r.bibtex).not.toContain("&amp;");
  });

  test("arXiv Atom", () => {
    const r = toResult(parseArxiv(fx("arxiv.xml"), "1706.03762"));
    expect(r).toMatchObject({ key: "vaswani2017attention", title: "Attention Is All You Need", year: 2017, source: "arxiv" });
    expect(r.authors).toHaveLength(8);
    expect(r.authors[5]).toBe("Aidan N. Gomez");
    expect(r.bibtex).toContain("author        = {Vaswani, Ashish and Shazeer, Noam");
    expect(r.bibtex).toContain("Gomez, Aidan N. and");
    expect(r.bibtex).toContain("eprint        = {1706.03762}");
    expect(r.bibtex).toContain("archivePrefix = {arXiv}");
    expect(r.bibtex).toContain("primaryClass  = {cs.CL}");
    expect(r.bibtex).toContain("url           = {https://arxiv.org/abs/1706.03762}");
    expect(() => parseArxiv('<feed><entry><id>http://arxiv.org/api/errors#incorrect_id_format</id><title>Error</title></entry></feed>', "x")).toThrow(NotFoundError);
    expect(() => parseArxiv("<feed></feed>", "1234.56789")).toThrow(NotFoundError);
  });

  test("Open Library", () => {
    const r = toResult(parseOpenLibrary(JSON.parse(fx("openlibrary.json")), "9780262033848"));
    expect(r).toMatchObject({ key: "cormen2009introduction", title: "Introduction to Algorithms", year: 2009, source: "openlibrary" });
    expect(r.bibtex).toContain("author    = {Cormen, Thomas H. and Leiserson, Charles E. and Rivest, Ronald L. and Stein, Clifford}");
    expect(r.bibtex).toContain("publisher = {The MIT Press}");
    expect(r.bibtex).toContain("address   = {Cambridge, MA, USA}");
    expect(r.bibtex).toContain("isbn      = {9780262033848}");
    expect(() => parseOpenLibrary({}, "9780262033848")).toThrow(NotFoundError);
  });

  test("escaping, names, keys, de-duplication", () => {
    expect(escapeBibtex("50% of {A} & B_c #1 $x$ ~ ^ \\")).toBe("50\\% of \\{A\\} \\& B\\_c \\#1 \\$x\\$ \\textasciitilde{} \\textasciicircum{} \\textbackslash{}");
    expect(splitName("Ludwig van Beethoven")).toEqual({ family: "van Beethoven", given: "Ludwig" });
    expect(splitName("Martin Luther King Jr.")).toEqual({ family: "King Jr.", given: "Martin Luther" });
    expect(splitName("Knuth, Donald E.")).toEqual({ family: "Knuth", given: "Donald E." });
    expect(citeKey({ authors: [{ family: "Müller-Lüdenscheidt" }], year: 2020, title: "The Über <i>Analysis</i> of things" })).toBe("mullerludenscheidt2020uber");
    expect(citeKey({ authors: [], year: undefined, title: "On a" })).toBe("anon");
    expect(uniqueKey("smith2021attention", ["Smith2021Attention", "smith2021attentionb"])).toBe("smith2021attentionc");
    expect(bibKeys("@article{a1,\n}\n@Book{ b-2 ,}\n@comment{x,}\n@string{s = {x}}")).toEqual(["a1", "b-2"]);
    const rec = parseCrossref({ message: { type: "journal-article", title: ["<i>In vivo</i> study of 5% H<sub>2</sub>O"], author: [{ given: "A", family: "Smith" }, { given: "A", family: "Smith" }, { name: "World Health Organization" }], issued: { "date-parts": [[2021]] }, DOI: "10.1/x_y" } });
    const r = toResult(rec, ["smith2021vivo"]);
    expect(r.key).toBe("smith2021vivob");
    expect(r.bibtex).toContain("title  = {In vivo study of 5\\% H2O}");
    expect(r.bibtex).toContain("author = {Smith, A and {World Health Organization}}");
    expect(r.bibtex).toContain("doi    = {10.1/x_y}"); // verbatim field: not escaped
  });
});

describe("service (fake fetch)", () => {
  const fakeFetch = (impl: (url: string, init: RequestInit) => Response | Promise<Response>) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn: FetchFn = async (url, init) => { calls.push({ url, init }); return impl(url, init); };
    return { fn, calls };
  };

  test("fixed upstream URLs, generic User-Agent, 24h disk cache, key de-dup", async () => {
    const f = fakeFetch((url) => new Response(url.includes("crossref") ? fx("crossref-journal.json") : url.includes("arxiv") ? fx("arxiv.xml") : fx("openlibrary.json")));
    const dir = tmp();
    const svc = createCiteService({ cacheDir: dir, fetch: f.fn });
    expect((await svc.lookup("https://doi.org/10.1038/nature14539")).key).toBe("lecun2015deep");
    expect((await svc.lookup("10.1038/NATURE14539", ["lecun2015deep"])).key).toBe("lecun2015deepb");
    expect(f.calls).toHaveLength(1); // second lookup served from cache (case-insensitive DOI)
    expect(f.calls[0]!.url).toBe("https://api.crossref.org/works/10.1038%2Fnature14539");
    const ua = new Headers(f.calls[0]!.init.headers).get("user-agent")!;
    expect(ua).toContain("typst-collab");
    expect(ua).not.toMatch(/@|mailto/);
    await svc.lookup("arXiv:1706.03762");
    await svc.lookup("9780262033848");
    expect(f.calls.map((c) => new URL(c.url).host)).toEqual(["api.crossref.org", "export.arxiv.org", "openlibrary.org"]);
    expect(readdirSync(dir).filter((n) => n.endsWith(".json"))).toHaveLength(3);
    // a fresh service instance reuses the disk cache
    const f2 = fakeFetch(() => { throw new Error("should not fetch"); });
    expect((await createCiteService({ cacheDir: dir, fetch: f2.fn }).lookup("1706.03762")).key).toBe("vaswani2017attention");
  });

  test("offline / slow / missing upstreams give clear 502 / 504 / 404", async () => {
    const status = async (impl: FetchFn, q = "10.1038/nature14539", timeoutMs?: number) => {
      try { await createCiteService({ cacheDir: tmp(), fetch: impl, timeoutMs }).lookup(q); } catch (e) { return [(e as AppError).status, (e as Error).message] as const; }
      throw new Error("expected failure");
    };
    const offline = await status(async () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); });
    expect(offline[0]).toBe(502);
    expect(offline[1]).toContain("outbound internet access");
    const slow = await status((_u, init) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason))), "10.1038/nature14539", 50);
    expect(slow[0]).toBe(504);
    expect(slow[1]).toContain("did not answer within");
    expect((await status(async () => new Response("nope", { status: 404 })))[0]).toBe(404);
    expect((await status(async () => new Response("err", { status: 503 })))[0]).toBe(502);
    expect((await status(async () => new Response("<html>", { status: 200 })))[0]).toBe(502);
    expect((await status(async () => new Response("{}"), "9780262033848"))[0]).toBe(404);
  });
});

describe("route", () => {
  test("GET /api/cite/lookup validates input before any network access", async () => {
    const { makeCore } = await import("../../test/helpers");
    const core = await makeCore();
    try {
      for (const q of ["", "http://169.254.169.254/latest", "not a reference"]) {
        const r = await core.app.request(`/api/cite/lookup?q=${encodeURIComponent(q)}`);
        expect(r.status).toBe(400);
        expect(((await r.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
      }
      expect((await core.app.request(`/api/cite/lookup?q=1706.03762&project=nope000000`)).status).toBe(404);
    } finally {
      core.cleanup();
    }
  });
});
