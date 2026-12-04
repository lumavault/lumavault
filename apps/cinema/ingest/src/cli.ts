import { existsSync } from 'node:fs'
import { createElement } from 'react'
import { render } from 'ink'

import { parseBackfillArgs, runBackfillAudio } from './backfill-audio.js'
import { loadConfig, loadLibraryConfig } from './config.js'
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

async function runBackfillCommand(argv: string[]): Promise<void> {
  const args = parseBackfillArgs(argv)
  const config = loadLibraryConfig(process.env)
  const controller = new AbortController()
  const quit = () => {
    if (controller.signal.aborted) return
    console.log('Stopping backfill...')
    controller.abort()
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, quit)
  }

  const library = createLibraryFromConfig(config)
  await library.checkSuperAdmin(controller.signal)
  const summary = await runBackfillAudio(library, {
    ...args,
    signal: controller.signal,
  })
  if (summary.failed > 0) {
    process.exitCode = 1
  }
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

if (process.argv[2] === 'backfill-audio') {
  try {
    await runBackfillCommand(process.argv.slice(3))
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  }
} else {
  await runWatchCommand()
}
