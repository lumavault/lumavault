import { existsSync } from 'node:fs'
import { createElement } from 'react'
import { render } from 'ink'

import { loadConfig } from './config.js'
import { createLibraryFromConfig } from './library.js'
import { runIngest } from './runner.js'
import type { IngestEvent } from './types.js'
import { App } from './view/app.js'
import { createPlainPrinter } from './view/format.js'
import { createViewStore, stoppingMessage } from './view/state.js'

// Settings can also live in a .env file next to package.json. Real environment variables win.
if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

async function runWatchCommand(): Promise<void> {
  const config = loadConfig(process.env)
  const controller = new AbortController()
  const store = createViewStore()

  // A terminal gets the live view; piped output or a service manager gets plain log lines.
  const interactive = Boolean(process.stdout.isTTY && process.stdin.isTTY)
  const quit = () => {
    if (controller.signal.aborted) return
    store.markStopping()
    if (!interactive) console.log(stoppingMessage(store.getState().active))
    controller.abort()
  }
  const ui = interactive
    ? render(createElement(App, { store, onQuit: quit }), {
        exitOnCtrlC: false,
      })
    : null
  const printLine = createPlainPrinter((line) => console.log(line))
  const onEvent = (event: IngestEvent) => {
    store.dispatch(event)
    if (!ui) printLine(event)
  }

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, quit)
  }

  try {
    await runIngest(createLibraryFromConfig(config), {
      ingestDir: config.ingestDir,
      subtitleDir: config.subtitleDir,
      signal: controller.signal,
      onEvent,
    })
  } catch (err) {
    if (!controller.signal.aborted) {
      ui?.unmount()
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  } finally {
    ui?.unmount()
  }
}

await runWatchCommand()
