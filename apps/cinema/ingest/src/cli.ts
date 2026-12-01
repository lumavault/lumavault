import { existsSync } from 'node:fs'

import { loadConfig } from './config.js'
import { createLibraryFromConfig } from './library.js'
import { runIngest } from './runner.js'

// Settings can also live in a .env file next to package.json. Real environment variables win.
if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const config = loadConfig(process.env)
const controller = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    console.log('stopping after the current step')
    controller.abort()
  })
}

try {
  await runIngest(createLibraryFromConfig(config), {
    ingestDir: config.ingestDir,
    subtitleDir: config.subtitleDir,
    signal: controller.signal,
  })
} catch (err) {
  if (!controller.signal.aborted) {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  }
}
