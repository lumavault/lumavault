import { defineConfig } from 'vitest/config'

// Unit tests run inside make test-js and must stay fast and browser-free.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/**/*.integration.test.ts'],
  },
})
