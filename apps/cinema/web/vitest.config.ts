import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    // CI runs every workspace's tests at once on a small runner, where one player test can take
    // over 5s. Keep this above asyncUtilTimeout in the setup file so a missing element reports
    // which query failed instead of a bare test timeout.
    testTimeout: 15_000,
    setupFiles: ['./test/support/setup.ts'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
})
