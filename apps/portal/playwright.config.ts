import { defineConfig, devices } from '@playwright/test'

// The suite expects an empty database because it runs first-run setup. CI starts from a fresh
// one; locally, run it against a throwaway database with make dev style settings.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // Every server inherits process.env, so the settings come from CI or the local shell.
  webServer: [
    {
      // First-run setup checks the instance limit against the Gateway's disk.
      command: 'go run ./core/cmd/lumavault',
      cwd: '../..',
      url: 'http://localhost:8080/healthz',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: process.env.CI
        ? 'pnpm --dir ../api start'
        : 'pnpm --dir ../api run dev',
      url: 'http://localhost:4000/healthz',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: 'pnpm run dev',
      url: 'http://localhost:3000',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
})
