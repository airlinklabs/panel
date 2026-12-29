import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

/** Tests the built demo as a static site: `pnpm --filter @airlink/web build:demo` first. */
const chrome = process.env.E2E_BROWSER ?? '/opt/pw-browsers/chromium'
export default defineConfig({
  testDir: 'demo',
  workers: 4,
  timeout: 150_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: '../.dev/demo-tests',
  webServer: {
    command: 'pnpm --filter @airlink/web preview:demo',
    url: 'http://localhost:4180',
    reuseExistingServer: true,
  },
  use: {
    actionTimeout: 8000,
    baseURL: 'http://localhost:4180',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    colorScheme: 'dark',
    ...(existsSync(chrome) ? { launchOptions: { executablePath: chrome } } : {}),
  },
})
