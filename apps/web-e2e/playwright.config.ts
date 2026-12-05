// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Browser tests for the built web app (`bun run e2e`): accessibility checks with axe and a
// keyboard-only smoke test. They run against the web app's `vite preview`, so build it first
// (`bun run build`). A package of their own, so the Playwright test rules and types stay here.

import { defineConfig, devices } from "@playwright/test";

const PORT = 4174;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  timeout: 60_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    // The service worker would cache the app between tests. The offline tests allow it, and
    // serve the build from servers of their own (e2e/server.ts).
    serviceWorkers: "block",
    trace: "off",
    // CI installs the browser this Playwright version expects. Elsewhere, an already
    // installed Chromium can be used instead.
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined },
  },
  webServer: {
    command: `bun run --cwd ../web preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
