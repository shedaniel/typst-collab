// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IdentityMenu } from "./IdentityMenu";
import { useIdentity } from "~/lib/identity";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = (taken: string[] = []) => act(() => { root.render(<IdentityMenu takenNames={taken} />); });

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  useIdentity.setState({ identity: { name: "Quiet Otter", icon: "fox", color: "#0e7490", kind: "human" } });
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });

/** What a real keystroke does to a React-controlled input: native value set, then an `input` event. */
function type(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, text);
  act(() => { el.dispatchEvent(new Event("input", { bubbles: true })); });
}

function openAndFocus(): HTMLInputElement {
  const trigger = document.querySelector<HTMLButtonElement>("button.identity-btn")!;
  trigger.focus();
  act(() => trigger.click());
  const input = document.querySelector<HTMLInputElement>("input[aria-label='Display name']")!;
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  return input;
}

describe("display name field", () => {
  it("keeps the same input focused while typing, including across parent re-renders (remote awareness updates)", () => {
    render([]);
    const input = openAndFocus();
    let text = "";
    for (const [i, ch] of [..."Ada Lovelace"].entries()) {
      text += ch;
      type(input, text);
      // a collaborator joins or moves mid-typing: the parent re-renders with a brand new array and a fresh onClose
      if (i % 3 === 0) render([`Someone ${i}`]);
      expect(document.querySelector("input[aria-label='Display name']")).toBe(input); // never remounted
      expect(document.activeElement).toBe(input); // never blurred
      expect(input.value).toBe(text); // every character arrived
    }
    expect(useIdentity.getState().identity.name).toBe("Quiet Otter"); // nothing committed per keystroke
  });

  it("commits on Enter, trimmed and limited to 32 characters", () => {
    render([]);
    const input = openAndFocus();
    type(input, "  " + "x".repeat(40) + "  ");
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(useIdentity.getState().identity.name).toBe("x".repeat(32));
  });

  it("commits on blur", () => {
    render([]);
    const input = openAndFocus();
    type(input, "Grace");
    act(() => input.blur());
    expect(useIdentity.getState().identity.name).toBe("Grace");
  });

  it("Escape restores the previous name and keeps the popover open", () => {
    render([]);
    const input = openAndFocus();
    type(input, "Nope");
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(input.value).toBe("Quiet Otter");
    expect(useIdentity.getState().identity.name).toBe("Quiet Otter");
    expect(document.querySelector("input[aria-label='Display name']")).toBe(input);
  });

  it("a name taken by someone in the project shows a hint instead of re-rolling, and can be kept anyway", () => {
    render(["Grace"]);
    const input = openAndFocus();
    type(input, "grace");
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(useIdentity.getState().identity.name).toBe("Quiet Otter");
    expect(document.querySelector(".identity-pop__hint")?.textContent).toContain("already called");
    act(() => document.querySelector<HTMLButtonElement>(".identity-pop__hint button")!.click());
    expect(useIdentity.getState().identity.name).toBe("grace");
    expect(document.querySelector(".identity-pop__hint")).toBeNull();
  });

  it("an empty name falls back to the previous one", () => {
    render([]);
    const input = openAndFocus();
    type(input, "   ");
    act(() => input.blur());
    expect(useIdentity.getState().identity.name).toBe("Quiet Otter");
    expect(input.value).toBe("Quiet Otter");
  });
});
