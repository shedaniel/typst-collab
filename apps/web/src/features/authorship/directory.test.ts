import { describe, expect, it } from "vitest";
import { indexAuthors } from "./directory";

describe("author directory", () => {
  it("maps any name an author ever had to their current identity (so stored comment authors follow renames and colours)", () => {
    const m = indexAuthors([
      ["1", { id: "h:a", name: "Swift Otter", icon: "otter", color: "#111111", kind: "human", at: 1 }],
      ["2", { id: "h:a", name: "Ada", icon: "fox", color: "#222222", kind: "human", at: 5 }],
      ["3", { id: "h:b", name: "Kai", icon: "owl", color: "#333333", kind: "human", at: 2 }],
    ]);
    expect(m.get("Swift Otter")).toMatchObject({ name: "Ada", color: "#222222", icon: "fox" });
    expect(m.get("Ada")).toMatchObject({ color: "#222222" });
    expect(m.get("Kai")).toMatchObject({ color: "#333333" });
    expect(m.get("Nobody")).toBeUndefined();
  });
});
