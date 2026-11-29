import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process'
import { createServer, type AddressInfo, type Server } from 'node:net'

import {
  DEFAULT_HEALTH_INTERVAL_MS,
  DEFAULT_HEALTH_TIMEOUT_MS,
  DEFAULT_STOP_TIMEOUT_MS,
} from './constants'
import type { ManagedService } from './types'

export interface SpawnServiceOptions {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly stdio?: StdioOptions
  readonly stopTimeoutMs?: number
}

// Reserves one ephemeral TCP port per name simultaneously so no two names share a port.
export async function allocatePorts(
  names: readonly string[],
  host = '127.0.0.1',
): Promise<Record<string, number>> {
  const servers: Server[] = []
  const result: Record<string, number> = {}
  try {
    for (const name of names) {
      const server = createServer()
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, host, () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      servers.push(server)
      const addr = server.address() as AddressInfo | null
      if (!addr) {
        throw new Error(`failed to allocate port for ${name}`)
      }
      result[name] = addr.port
    }
    return result
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve())
          }),
      ),
    )
  }
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    // Negative PID signals the detached child's entire process group on POSIX systems.
    process.kill(-pid, signal)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
      return
    }
    try {
      process.kill(pid, signal)
    } catch (innerErr) {
      if ((innerErr as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw innerErr
      }
    }
  }
}

export function spawnService(
  name: string,
  command: string,
  args: readonly string[],
  options: SpawnServiceOptions = {},
): ManagedService & { readonly child: ChildProcess } {
  const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: options.stdio ?? 'ignore',
    detached: true,
  })

  let exited = false
  const exitPromise = new Promise<void>((resolve) => {
    const done = () => {
      exited = true
      resolve()
    }
    child.once('exit', done)
    child.once('error', done)
  })

  let stopPromise: Promise<void> | undefined

  return {
    name,
    child,
    stop(): Promise<void> {
      if (stopPromise) {
        return stopPromise
      }
      stopPromise = (async () => {
        if (exited || child.exitCode !== null || child.signalCode !== null) {
          return
        }
        const pid = child.pid
        if (!pid) {
          return
        }
        signalProcessGroup(pid, 'SIGTERM')

        let timer: ReturnType<typeof setTimeout> | undefined
        const timedOut = await Promise.race([
          exitPromise.then(() => false),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), stopTimeoutMs)
            timer.unref()
          }),
        ])
        if (timer) {
          clearTimeout(timer)
        }
        if (timedOut && !exited) {
          signalProcessGroup(pid, 'SIGKILL')
          await exitPromise
        }
      })()
      return stopPromise
    },
  }
}

export async function stopServices(
  services: readonly ManagedService[],
): Promise<void> {
  const errors: unknown[] = []
  for (let i = services.length - 1; i >= 0; i--) {
    const service = services[i]
    if (!service) continue
    try {
      await service.stop()
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length === 1) {
    throw errors[0]
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, 'failed to stop one or more services')
  }
}

export async function waitForHttpOk(
  url: string,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
  const intervalMs = options.intervalMs ?? DEFAULT_HEALTH_INTERVAL_MS
  const deadline = Date.now() + timeoutMs
  let lastError = 'no response'

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) {
        return
      }
      lastError = `HTTP ${response.status}`
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  throw new Error(
    `timed out waiting for ${url} after ${timeoutMs}ms (${lastError})`,
  )
}
