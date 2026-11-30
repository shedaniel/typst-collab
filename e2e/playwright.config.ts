import { defineConfig, devices } from "@playwright/test";

const CI = !!process.env.CI;

export default defineConfig({
  testDir: "./tests",
  outputDir: "./artifacts/test-results",
  globalSetup: "./support/global-setup.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : CI ? 2 : 4,
  reporter: CI
    ? [["list"], ["github"], ["html", { outputFolder: "artifacts/report", open: "never" }]]
    : [["list"], ["html", { outputFolder: "artifacts/report", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: CI ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "en-US",
    timezoneId: "UTC",
    // the app is an installable PWA-ish SPA; keep service workers (if any) out of the way of fresh servers per run
    serviceWorkers: "block",
  },
  // One Playwright project per server the global setup starts (see support/env.ts PROJECT_SERVER).
  projects: [
    { name: "none", testDir: "./tests/none" },
    { name: "accounts", testDir: "./tests/accounts" },
    { name: "admin", testDir: "./tests/admin" },
    { name: "limits", testDir: "./tests/limits" },
    { name: "bootstrap", testDir: "./tests/bootstrap" },
  ],
});
