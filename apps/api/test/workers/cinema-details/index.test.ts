import type { ModuleContext } from '#/server/modules.js'
import { loadModules } from '#/server/modules.js'
import { createCinemaDetailsWorker } from '#/workers/cinema-details/index.js'
import { describe, expect, it } from 'vitest'

describe('cinema-details module registration', () => {
  it('registers the cinema-details module once in loadModules', async () => {
    const names = (await loadModules()).map((m) => m.name)
    expect(names.filter((name) => name === 'cinema-details')).toEqual([
      'cinema-details',
    ])
  })
})

describe('cinema-details worker', () => {
  it('runs on demand, shares an in-flight pass and stops cleanly', async () => {
    // With no TMDB key a pass touches neither the database nor TMDB.
    const ctx = {
      db: undefined,
      config: {},
      tmdb: undefined,
    } as unknown as Pick<ModuleContext, 'db' | 'config' | 'tmdb'>
    const worker = createCinemaDetailsWorker(ctx)
    const first = worker.runOnce()
    expect(worker.runOnce()).toBe(first)
    expect(await first).toEqual({
      fetched: 0,
      failed: 0,
      stoppedByTmdb: false,
      notConfigured: true,
    })
    await worker.stop()
  })
})
