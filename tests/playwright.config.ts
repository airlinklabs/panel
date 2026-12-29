import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

/**
 * Needs a running panel with one online node: `tests/stack.sh` starts both.
 * E2E_URL, E2E_USER and E2E_PASSWORD point the tests somewhere else. Never use a panel with real servers.
 * E2E_SETUP is the setup link of a new installation: the tests then create the first account through it.
 * E2E_SELF_SIGNED=1 accepts any certificate.
 */
const chrome = process.env.E2E_BROWSER ?? '/opt/pw-browsers/chromium'
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/setup.ts',
  timeout: 75_000,
  expect: { timeout: 15_000 },
  workers: 4,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT ?? '../.dev/e2e',
  projects: [
    { name: 'main', testIgnore: /(extensions|free-hosting)\.spec/ },
    // Plugins appear for everybody and would disturb the others.
    { name: 'extensions', testMatch: /extensions\.spec/, dependencies: ['main'] },
    { name: 'free-hosting', testMatch: /free-hosting\.spec/, dependencies: ['extensions'] },
  ],
  use: {
    ignoreHTTPSErrors: !!process.env.E2E_SELF_SIGNED,
    actionTimeout: 10_000,
    baseURL: process.env.E2E_URL ?? 'http://localhost:5173',
    storageState: process.env.E2E_STATE ?? '../.dev/e2e-state.json',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    colorScheme: 'dark',
    ...(existsSync(chrome) ? { launchOptions: { executablePath: chrome } } : {}),
  },
})
