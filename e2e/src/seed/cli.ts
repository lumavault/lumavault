import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import { isScenarioName, scenarios, seedContextFromEnv } from './index'

// The repo's .env holds the port and database overrides make dev reads, and wins over the
// shell environment there too, since scripts/dev.sh sources it.
const envFile = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../.env',
)
if (existsSync(envFile)) {
  Object.assign(process.env, parseEnv(readFileSync(envFile, 'utf8')))
}

const name = process.argv[2] ?? ''
if (!isScenarioName(name)) {
  console.error(
    `Usage: make seed SCENARIO=<name>\nScenarios: ${Object.keys(scenarios).join(', ')}`,
  )
  process.exit(2)
}

const ctx = seedContextFromEnv()
ctx.log(`Seeding ${name} into ${ctx.apiUrl}`)
try {
  await scenarios[name](ctx)
} catch (err) {
  // The messages say what to start or set, so a stack trace would only bury them.
  console.error(`Seeding ${name} failed: ${(err as Error).message}`)
  process.exit(1)
}
ctx.log(`Done. Open ${ctx.portalUrl} to see it.`)
