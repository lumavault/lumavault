import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { ListedObject, StorageGateway } from '#/lib/storage-gateway.js'
import { loadModules, workerDefinitions } from '#/server/modules.js'
import { APP_NAMESPACE } from '#/services/quotas/index.js'
import {
  CINEMA_SOURCES_UNCLAIMED_WORKER_ID,
  deleteUnclaimedCinemaObjects,
  UNCLAIMED_GRACE_MS,
} from '#/workers/cinema-sources-unclaimed/index.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const MINUTE_MS = 60 * 1000

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>
// Each inner array is one page the fake Gateway returns, in order.
let pages: ListedObject[][]
let listedNamespaces: number[]
let deleted: string[]
let failDelete: Set<string>

function aged(id: string, ageMs: number | null): ListedObject {
  return {
    id,
    createdAt: ageMs === null ? null : new Date(NOW.getTime() - ageMs),
  }
}

const OLD = UNCLAIMED_GRACE_MS + MINUTE_MS
const NEW = UNCLAIMED_GRACE_MS - MINUTE_MS

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  const gateway = {
    async listObjects(namespace: number, cursor?: string) {
      listedNamespaces.push(namespace)
      const index = cursor ? Number(cursor) : 0
      const next = index + 1
      return {
        objects: pages[index] ?? [],
        cursor: next < pages.length ? String(next) : undefined,
      }
    },
    async delete(objectId: string) {
      if (failDelete.has(objectId)) {
        throw new Error('gateway unavailable')
      }
      deleted.push(objectId)
    },
  } as unknown as StorageGateway
  ctx = createTestContext(database, { gateway })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  pages = []
  listedNamespaces = []
  deleted = []
  failDelete = new Set()
  await ctx.db.delete(iamObjectClaims)
})

describe('deleteUnclaimedCinemaObjects', () => {
  it('deletes only old Cinema objects that no claim names, across every page', async () => {
    await ctx.db.insert(iamObjectClaims).values([
      { objectId: 'claimed', app: 'cinema', bytes: 10n },
      {
        objectId: 'released',
        app: 'cinema',
        bytes: 10n,
        releasedAt: NOW,
      },
    ])
    pages = [
      [aged('fresh', NEW), aged('claimed', OLD), aged('no-time', null)],
      [aged('orphan-1', OLD), aged('released', OLD)],
      [aged('orphan-2', OLD * 3)],
    ]

    const summary = await deleteUnclaimedCinemaObjects(ctx, { now: NOW })

    expect(listedNamespaces).toEqual([
      APP_NAMESPACE.cinema,
      APP_NAMESPACE.cinema,
      APP_NAMESPACE.cinema,
    ])
    expect(deleted).toEqual(['orphan-1', 'orphan-2'])
    expect(summary).toEqual({ deleted: 2, failed: 0 })
  })

  it('counts a failed delete and keeps going', async () => {
    pages = [[aged('stuck', OLD), aged('orphan', OLD)]]
    failDelete.add('stuck')
    const errors: unknown[] = []

    const summary = await deleteUnclaimedCinemaObjects(ctx, {
      now: NOW,
      onError: (err) => errors.push(err),
    })

    expect(deleted).toEqual(['orphan'])
    expect(summary).toEqual({ deleted: 1, failed: 1 })
    expect(errors).toHaveLength(1)
  })

  it('is registered as an hourly Portal worker that reports what it deleted', async () => {
    pages = [[aged('orphan', OLD)]]
    const worker = workerDefinitions(await loadModules()).find(
      (w) => w.id === CINEMA_SOURCES_UNCLAIMED_WORKER_ID,
    )
    expect(worker?.schedule).toBe('Every 1 hour (24h grace period)')
    expect(await worker!.run(ctx, { ignoreGracePeriod: false })).toBe(
      'Deleted 1 unclaimed object',
    )
    expect(deleted).toEqual(['orphan'])
  })
})
