import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

import { DEFAULT_STATE_DIR_NAME } from '#/fork/constants'
import type { CliIo } from '#/runner/cli'
import type { FlowTree } from '#/runner/types'
import { DEFAULT_VIEWER_PORT, VIEWER_USAGE } from './constants'
import { startViewerServer } from './server'
import type { ParsedUiArgs, UiCliOptions, ViewerServer } from './types'

function readFlagValue(
  args: readonly string[],
  index: number,
  flag: string,
  inlineValue?: string,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new Error(`missing value for ${flag}`)
    }
    return { value: inlineValue, nextIndex: index }
  }
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`missing value for ${flag}`)
  }
  return { value, nextIndex: index + 1 }
}

export function parseUiArgs(args: readonly string[]): ParsedUiArgs {
  let entryPath: string | undefined
  let stateDir: string | undefined
  let port: number | undefined
  let open = true

  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (!token) continue

    if (!token.startsWith('--')) {
      if (entryPath !== undefined) {
        throw new Error(`unexpected argument: ${token}`)
      }
      entryPath = token
      continue
    }

    const eqIndex = token.indexOf('=')
    const flag = eqIndex === -1 ? token : token.slice(0, eqIndex)
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1)

    if (flag === '--no-open') {
      if (inlineValue !== undefined) {
        throw new Error('--no-open does not take a value')
      }
      open = false
      continue
    }

    if (flag === '--state-dir') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      stateDir = parsed.value
      continue
    }

    if (flag === '--port') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      if (!/^(?:0|[1-9]\d*)$/.test(parsed.value)) {
        throw new Error(
          `--port must be an integer between 0 and 65535, got ${parsed.value}`,
        )
      }
      const numericPort = Number(parsed.value)
      if (!Number.isSafeInteger(numericPort) || numericPort > 65535) {
        throw new Error(
          `--port must be an integer between 0 and 65535, got ${parsed.value}`,
        )
      }
      port = numericPort
      continue
    }

    throw new Error(`unknown option: ${flag}`)
  }

  if (!entryPath) {
    throw new Error(VIEWER_USAGE)
  }

  return {
    entryPath,
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(port !== undefined ? { port } : {}),
    open,
  }
}

export function openBrowserUrl(url: string): Promise<void> {
  return new Promise<void>((resolveOpen, rejectOpen) => {
    const [cmd, cmdArgs] =
      process.platform === 'darwin'
        ? (['open', [url]] as const)
        : process.platform === 'win32'
          ? (['cmd', ['/c', 'start', '', url]] as const)
          : (['xdg-open', [url]] as const)

    const child = spawn(cmd, [...cmdArgs], {
      detached: true,
      stdio: 'ignore',
    })
    child.once('error', rejectOpen)
    child.once('spawn', () => {
      child.unref()
      resolveOpen()
    })
  })
}

export async function runUiCommand(
  args: readonly string[],
  io: CliIo,
  cwd: string = process.cwd(),
  options: UiCliOptions = {},
): Promise<number> {
  let parsed: ParsedUiArgs
  try {
    parsed = parseUiArgs(args)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  let tree: FlowTree
  try {
    const load =
      options.loadFlowTree ?? (await import('#/runner/cli')).loadFlowTree
    tree = await load(parsed.entryPath, cwd)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  const stateDir = resolve(
    cwd,
    options.stateDir ?? parsed.stateDir ?? DEFAULT_STATE_DIR_NAME,
  )
  const port = options.port ?? parsed.port ?? DEFAULT_VIEWER_PORT
  const shouldOpen = options.open ?? parsed.open

  let server: ViewerServer
  try {
    const start = options.startViewerServer ?? startViewerServer
    server = await start({ tree, stateDir, port })
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  io.stdout(`lumaflow: viewer listening at ${server.url}`)
  if (!tree.stack) {
    io.stdout(
      'lumaflow: flow tree has no stack; live replay buttons are disabled',
    )
  }

  if (shouldOpen) {
    const openFn = options.openBrowser ?? openBrowserUrl
    try {
      await openFn(server.url)
    } catch (err) {
      io.stderr(
        `lumaflow: unable to open browser (${err instanceof Error ? err.message : String(err)})`,
      )
    }
  }

  let onSignal: (() => void) | undefined
  try {
    if (options.waitForShutdown) {
      await options.waitForShutdown()
    } else if (options.installSignalHandlers !== false) {
      await new Promise<void>((resolveWait) => {
        onSignal = () => {
          resolveWait()
        }
        process.once('SIGINT', onSignal)
        process.once('SIGTERM', onSignal)
      })
    }
  } finally {
    if (onSignal && options.installSignalHandlers !== false) {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
    }
    await server.close()
  }

  return 0
}
