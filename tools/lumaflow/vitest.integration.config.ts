import { defineConfig } from 'vitest/config'

// Integration tests require Postgres or Playwright Chromium and are excluded from make test-js.
export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts'],
  },
})
