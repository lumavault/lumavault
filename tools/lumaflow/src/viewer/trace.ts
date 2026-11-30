import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import { TRACE_STOP_TIMEOUT_MS } from './constants'
import type {
  TraceLauncher,
  TraceProcessHandle,
  TraceRegistry,
} from './types'

const require = createRequire(import.meta.url)

function resolvePlaywrightCliPath(): string {
  const pkgPath = require.resolve('playwright/package.json')
  return join(dirname(pkgPath), 'cli.js')
}

export async function launchPlaywrightTrace(
  traceFilePath: string,
): Promise<TraceProcessHandle> {
  const cliJs = resolvePlaywrightCliPath()
  const child = spawn(process.execPath, [cliJs, 'show-trace', traceFilePath], {
    stdio: 'ignore',
  })

  await new Promise<void>((resolveSpawn, rejectSpawn) => {
    const onSpawn = () => {
      child.off('error', onError)
      resolveSpawn()
    }
    const onError = (err: Error) => {
      child.off('spawn', onSpawn)
      rejectSpawn(err)
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })

  let exited = child.exitCode !== null || child.signalCode !== null
  let stopPromise: Promise<void> | undefined
  const exitListeners = new Set<() => void>()

  const markExited = () => {
    if (exited) return
    exited = true
    for (const listener of [...exitListeners]) {
      try {
        listener()
      } catch {
        // Isolate exit listener errors during child teardown.
      }
    }
    exitListeners.clear()
  }

  child.once('exit', markExited)
  child.once('error', markExited)

  return {
    ...(child.pid !== undefined ? { pid: child.pid } : {}),
    onExit(listener: () => void): () => void {
      if (exited) {
        listener()
        return () => {}
      }
      exitListeners.add(listener)
      return () => {
        exitListeners.delete(listener)
      }
    },
    stop(): Promise<void> {
      if (exited) {
        return Promise.resolve()
      }
      if (!stopPromise) {
        stopPromise = new Promise<void>((resolveStop) => {
          const finish = () => {
            clearTimeout(killTimer)
            resolveStop()
          }
          child.once('exit', finish)
          child.once('error', finish)
          try {
            child.kill('SIGTERM')
          } catch {
            finish()
            return
          }
          const killTimer = setTimeout(() => {
            if (!exited) {
              try {
                child.kill('SIGKILL')
              } catch {
                // Process already exited.
              }
            }
            finish()
          }, TRACE_STOP_TIMEOUT_MS)
          killTimer.unref()
        })
      }
      return stopPromise
    },
  }
}

export function createTraceRegistry(
  launcher: TraceLauncher = launchPlaywrightTrace,
): TraceRegistry {
  const active = new Set<TraceProcessHandle>()
  let closed = false

  return {
    async launch(traceFilePath: string): Promise<TraceProcessHandle> {
      if (closed) {
        throw new Error('trace registry is closed')
      }
      const handle = await launcher(traceFilePath)
      if (closed) {
        await Promise.resolve(handle.stop()).catch(() => {})
        throw new Error('trace registry is closed')
      }
      active.add(handle)
      handle.onExit(() => {
        active.delete(handle)
      })
      return handle
    },
    async closeAll(): Promise<void> {
      closed = true
      const handles = [...active]
      active.clear()
      await Promise.allSettled(handles.map((handle) => handle.stop()))
    },
    size(): number {
      return active.size
    },
  }
}
