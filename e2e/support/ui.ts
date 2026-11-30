/** UI flows of the accounts screens shared by several specs. */
import { expect, type Page } from "@playwright/test";

export async function loginViaUi(page: Page, username: string, password: string, next = "/") {
  await page.goto(next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function expectHome(page: Page) {
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
}

/** Open the account popover (accounts mode) and return it. */
export async function openAccountMenu(page: Page) {
  await page.getByRole("button", { name: /^Account menu:/ }).click();
  const pop = page.getByRole("dialog", { name: "Your account" });
  await expect(pop).toBeVisible();
  return pop;
}

export async function signOutViaUi(page: Page) {
  const pop = await openAccountMenu(page);
  await pop.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}
