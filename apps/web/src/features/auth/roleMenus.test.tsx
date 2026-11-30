// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextMenu, type MenuItem } from "~/ui/Menu";
import { buildCommands } from "~/features/palette/commands";
import { applyAccess, FULL_ACCESS, useAccess } from "./access";
import { gateMenu } from "./menuGate";
import { resetAuthForTests, useAuth } from "~/lib/auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
beforeEach(() => { resetAuthForTests(); useAccess.setState({ projectId: null, ...FULL_ACCESS }); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); resetAuthForTests(); });

const never = () => undefined;
const tree: MenuItem[] = [
  { id: "new-file", needs: "edit", label: "New file", onSelect: never },
  { id: "main", needs: "manage", label: "Set as main file", onSelect: never },
  { separator: true },
  { id: "copy", label: "Copy path", onSelect: never },
  { id: "rename", needs: "edit", label: "Rename", onSelect: never },
  { separator: true },
  { id: "thread", needs: "comment", label: "Comment", onSelect: never },
  { id: "bold", needs: "edit", visible: true, label: "Bold", onSelect: never },
];
const role = (r: "viewer" | "commenter" | "editor" | "manager" | "owner") => {
  const edit = r === "editor" || r === "manager" || r === "owner"; const manage = r === "manager" || r === "owner";
  useAuth.setState({ mode: "accounts" });
  applyAccess("p", { role: r, canEdit: edit, canComment: r !== "viewer", canManage: manage, canDelete: r === "owner", canTransfer: r === "owner", canClone: false });
};
const shown = async () => {
  await act(async () => { root.render(<ContextMenu point={{ x: 10, y: 10 }} items={tree} onClose={() => undefined} />); });
  return [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((e) => `${e.textContent?.replace(/You have view-only access|You cannot comment here/, "")}${e.getAttribute("aria-disabled") === "true" ? " (disabled)" : ""}`);
};

describe("menus follow the role", () => {
  it("viewer: read-only actions only; discoverable ones are shown disabled", async () => {
    role("viewer");
    expect(await shown()).toEqual(["Copy path", "Bold (disabled)"]);
    expect(document.body.textContent).toMatch(/You have view-only access/);
  });
  it("commenter: keeps Comment, still no editing", async () => {
    role("commenter");
    expect(await shown()).toEqual(["Copy path", "Comment", "Bold (disabled)"]);
  });
  it("editor: everything except what needs project management", async () => {
    role("editor");
    expect(await shown()).toEqual(["New file", "Copy path", "Rename", "Comment", "Bold"]);
  });
  it("manager and owner: all of it", async () => {
    role("owner");
    expect(await shown()).toEqual(["New file", "Set as main file", "Copy path", "Rename", "Comment", "Bold"]);
  });
  it("none mode (no accounts) is unchanged: full access by default", async () => {
    expect(await shown()).toEqual(["New file", "Set as main file", "Copy path", "Rename", "Comment", "Bold"]);
  });
});

describe("gateMenu tidies what it leaves", () => {
  it("drops leading, trailing and doubled separators and orphan headings", () => {
    const items: MenuItem[] = [{ id: "a", needs: "edit", label: "A", onSelect: never }, { separator: true }, { heading: "H" }, { id: "b", needs: "edit", label: "B", onSelect: never }, { separator: true }, { id: "c", label: "C", onSelect: never }, { separator: true }];
    expect(gateMenu(items, { canEdit: false, canComment: false, canManage: false }).map((i) => ("id" in i ? i.id : "separator" in i ? "-" : "h"))).toEqual(["c"]);
  });
});

describe("command palette", () => {
  const ctx = { projectId: "p", projectName: "P", session: {} as never, mainFile: "main.typ" };
  it("does not offer commands that change the project to a viewer", () => {
    role("viewer");
    const ids = buildCommands(ctx).map((c) => c.id);
    expect(ids).toContain("nav.def"); expect(ids).toContain("ex.pdf");
    for (const id of ["ed.format", "ed.rename", "ed.fix", "ins.bold", "ins.fromlatex", "ed.sectionUp", "snip.lorem"]) expect(ids).not.toContain(id);
  });
  it("offers them to an editor", () => {
    role("editor");
    const ids = buildCommands(ctx).map((c) => c.id);
    for (const id of ["ed.format", "ed.rename", "ins.bold", "snip.lorem"]) expect(ids).toContain(id);
  });
});
