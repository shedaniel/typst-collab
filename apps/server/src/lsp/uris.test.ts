import { describe, expect, test } from "bun:test";
import { UriMapper } from "./uris";

describe("UriMapper", () => {
  const m = new UriMapper("/data/ws/ab cd", ["/var/data/ws/ab cd"]);

  test("client -> server rewrites root, children and map keys, not lookalikes", () => {
    const out = m.toServer<unknown>({
      rootUri: "file:///project/",
      uri: "file:///project/sub/a%20b.typ",
      bare: "file:///project",
      other: "file:///projects/x.typ",
      changes: { "file:///project/x.typ": [{ newText: "file:///project/y" }] },
      n: 1,
    });
    expect(out).toEqual({
      rootUri: "file:///data/ws/ab%20cd/",
      uri: "file:///data/ws/ab%20cd/sub/a%20b.typ",
      bare: "file:///data/ws/ab%20cd",
      other: "file:///projects/x.typ",
      changes: { "file:///data/ws/ab%20cd/x.typ": [{ newText: "file:///data/ws/ab%20cd/y" }] },
      n: 1,
    });
  });

  test("server -> client rewrites URIs and raw paths, including aliases", () => {
    expect(
      m.toClient({
        uri: "file:///data/ws/ab%20cd/main.typ",
        message: "file not found (searched at /var/data/ws/ab cd/img.png)",
        elsewhere: "file:///usr/share/x",
      }),
    ).toEqual({ uri: "file:///project/main.typ", message: "file not found (searched at /project/img.png)", elsewhere: "file:///usr/share/x" });
  });

  test("path conversions", () => {
    expect(m.clientUriToPath("file:///project/sub/a%20b.typ")).toBe("sub/a b.typ");
    expect(m.clientUriToPath("file:///elsewhere/a.typ")).toBeNull();
    expect(m.absolute("main.typ")).toBe("/data/ws/ab cd/main.typ");
    expect(m.mentionsServerPaths('{"uri":"file:///data/ws/ab%20cd/x"}')).toBe(true);
    expect(m.mentionsServerPaths('{"x":1}')).toBe(false);
  });
});
