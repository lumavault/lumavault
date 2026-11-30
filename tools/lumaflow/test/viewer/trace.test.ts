import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { createTraceRegistry, type TraceProcessHandle } from '#/index'
import { describe, expect, it } from 'vitest'

function createFakeTraceHandle(pid: number): {
  handle: TraceProcessHandle
  triggerExit: () => void
  stopCount: () => number
} {
  let stops = 0
  const listeners = new Set<() => void>()
  return {
    handle: {
      pid,
      stop() {
        stops += 1
        for (const fn of [...listeners]) fn()
        listeners.clear()
      },
      onExit(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    triggerExit() {
      for (const fn of [...listeners]) fn()
      listeners.clear()
    },
    stopCount: () => stops,
  }
}

describe('viewer trace launcher registry', () => {
  it('resolves playwright cli.js cleanly from @lumavault/lumaflow', () => {
    const require = createRequire(import.meta.url)
    const pkgPath = require.resolve('playwright/package.json')
    const cliPath = join(dirname(pkgPath), 'cli.js')
    expect(existsSync(cliPath)).toBe(true)
  })

  it('tracks launched trace processes, cleans up on exit, and stops all handles on closeAll', async () => {
    const launchedPaths: string[] = []
    const fakes = [createFakeTraceHandle(1001), createFakeTraceHandle(1002)]
    let idx = 0

    const registry = createTraceRegistry((traceFilePath) => {
      launchedPaths.push(traceFilePath)
      const next = fakes[idx++]!
      return next.handle
    })

    await registry.launch('/tmp/a/trace.zip')
    await registry.launch('/tmp/b/trace.zip')
    expect(launchedPaths).toEqual(['/tmp/a/trace.zip', '/tmp/b/trace.zip'])
    expect(registry.size()).toBe(2)

    fakes[0]!.triggerExit()
    expect(registry.size()).toBe(1)

    await registry.closeAll()
    expect(registry.size()).toBe(0)
    expect(fakes[0]!.stopCount()).toBe(0)
    expect(fakes[1]!.stopCount()).toBe(1)

    await expect(registry.launch('/tmp/c/trace.zip')).rejects.toThrow(/closed/)
  })

  it('stops a handle launched concurrently with closeAll', async () => {
    let resolveLaunch!: (handle: TraceProcessHandle) => void
    const fake = createFakeTraceHandle(2001)
    const registry = createTraceRegistry(
      () =>
        new Promise<TraceProcessHandle>((resolve) => {
          resolveLaunch = resolve
        }),
    )

    const launchPromise = registry.launch('/tmp/race/trace.zip')
    const closePromise = registry.closeAll()
    resolveLaunch(fake.handle)

    await expect(launchPromise).rejects.toThrow(/closed/)
    await closePromise
    expect(fake.stopCount()).toBe(1)
  })
})
