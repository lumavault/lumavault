import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // CI runs every workspace's tests at once on a small runner, next to the Go builds the
    // gateway tests start, where hashing a few chunks can take over 10s.
    testTimeout: 30_000,
  },
})
