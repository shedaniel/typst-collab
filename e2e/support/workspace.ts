/** Locators and waits for the workspace (editor + preview) shared by the specs. */
import { expect, type Locator, type Page } from "@playwright/test";

export const previewRegion = (page: Page) => page.getByRole("region", { name: "Preview", exact: true });
/** The rendered pages of the live preview (text content of the vector render). */
export const previewPages = (page: Page) => previewRegion(page).getByRole("region", { name: /^Document pages/ });
export const editorRegion = (page: Page) => page.getByRole("region", { name: "Editor", exact: true });
export const sidebar = (page: Page) => page.getByRole("complementary", { name: "Project sidebar" });
export const statusBar = (page: Page) => page.getByRole("contentinfo");
export const fileTree = (page: Page) => page.getByRole("tree", { name: "Project files" });
export const treeItem = (page: Page, name: string | RegExp) => fileTree(page).getByRole("treeitem", { name });

/** The preview compiled the current document (the status chip says "Up to date"). */
export async function waitForPreview(page: Page, timeout = 45_000) {
  await expect(previewRegion(page).getByRole("status").first()).toHaveText(/Up to date/, { timeout });
}

/** tinymist is connected (completion, diagnostics, hover work). */
export async function waitForLsp(page: Page, timeout = 45_000) {
  await expect(statusBar(page).getByRole("status", { name: "Language server ready" })).toBeVisible({ timeout });
}

export async function openSidebarTab(page: Page, name: "Files" | "Search" | "Outline" | "Comments" | "Bibliography") {
  const tab = sidebar(page).getByRole("tab", { name });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Text of the whole document as CodeMirror shows it (lines joined with \n). */
export async function editorText(page: Page): Promise<string> {
  // remote cursor flags (.cm-ySelectionCaret) live inside the lines; they are not document text
  return page.locator(".cm-content").first().evaluate((el) => Array.from(el.querySelectorAll(".cm-line")).map((l) => {
    const c = l.cloneNode(true) as HTMLElement;
    c.querySelectorAll(".cm-ySelectionCaret, .cm-widgetBuffer").forEach((n) => n.remove());
    return c.textContent ?? "";
  }).join("\n"));
}

export const toast = (page: Page, text: string | RegExp): Locator => page.getByRole("region", { name: "Notifications" }).getByText(text);
