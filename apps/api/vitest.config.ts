import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    globalSetup: './test/global.ts',
    include: ['test/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 40_000,
    pool: 'forks',
  },
})
