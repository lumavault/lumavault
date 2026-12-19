import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isScenarioName, scenarios, seedContextFromEnv } from './index'

// The repo's .env holds the same port and database overrides make dev reads.
const envFile = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../.env',
)
if (existsSync(envFile)) process.loadEnvFile(envFile)

const name = process.argv[2] ?? ''
if (!isScenarioName(name)) {
  console.error(
    `Usage: make seed SCENARIO=<name>\nScenarios: ${Object.keys(scenarios).join(', ')}`,
  )
  process.exit(2)
}

const ctx = seedContextFromEnv()
ctx.log(`Seeding ${name} into ${ctx.apiUrl}`)
await scenarios[name](ctx)
ctx.log(`Done. Open ${ctx.portalUrl} to see it.`)
