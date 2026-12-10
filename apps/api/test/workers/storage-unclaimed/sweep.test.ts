import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import type { ListedObject, StorageGateway } from '#/lib/storage-gateway.js'
import { loadModules, workerDefinitions } from '#/server/modules.js'
import { SYSTEM_ACTOR } from '#/services/audit/index.js'
import { APP_NAMESPACE, releaseObject } from '#/services/quotas/index.js'
import {
  deleteUnclaimedObjects,
  STORAGE_UNCLAIMED_WORKER_ID,
  UNCLAIMED_GRACE_MS,
} from '#/workers/storage-unclaimed/index.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z')
const MINUTE_MS = 60 * 1000
const APPS = Object.keys(APP_NAMESPACE) as IamApp[]

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>
// Per namespace, each inner array is one page the fake Gateway returns, in order.
let pages: Map<number, ListedObject[][]>
let listCalls: { namespace: number; limit?: number }[]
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
    async listObjects(
      namespace: number,
      options: { cursor?: string; limit?: number } = {},
    ) {
      listCalls.push({ namespace, limit: options.limit })
      const namespacePages = pages.get(namespace) ?? []
      const index = options.cursor ? Number(options.cursor) : 0
      const next = index + 1
      return {
        objects: namespacePages[index] ?? [],
        cursor: next < namespacePages.length ? String(next) : undefined,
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
  pages = new Map()
  listCalls = []
  deleted = []
  failDelete = new Set()
  await ctx.db.delete(iamObjectClaims)
})

describe('deleteUnclaimedObjects', () => {
  it.each(APPS)(
    'deletes old unclaimed and released %s objects and keeps claimed and newer ones',
    async (app) => {
      await ctx.db.insert(iamObjectClaims).values([
        { objectId: `${app}-claimed`, app, bytes: 10n },
        {
          objectId: `${app}-released`,
          app,
          bytes: 10n,
          releasedAt: NOW,
        },
        {
          objectId: `${app}-fresh-released`,
          app,
          bytes: 10n,
          releasedAt: NOW,
        },
      ])
      pages.set(APP_NAMESPACE[app], [
        [
          aged(`${app}-fresh`, NEW),
          aged(`${app}-fresh-released`, NEW),
          aged(`${app}-claimed`, OLD),
          aged(`${app}-no-time`, null),
        ],
        [aged(`${app}-orphan-1`, OLD), aged(`${app}-released`, OLD)],
        [aged(`${app}-orphan-2`, OLD * 3)],
      ])

      const summary = await deleteUnclaimedObjects(ctx, { now: NOW })

      expect(deleted).toEqual([
        `${app}-orphan-1`,
        `${app}-released`,
        `${app}-orphan-2`,
      ])
      expect(summary).toEqual({ deleted: 3, failed: 0 })
    },
  )

  it('lists every app namespace with the largest page size', async () => {
    await deleteUnclaimedObjects(ctx, { now: NOW })

    expect(listCalls).toEqual(
      Object.values(APP_NAMESPACE).map((namespace) => ({
        namespace,
        limit: 200,
      })),
    )
  })

  it('deletes an object on the next run when its release-time delete failed', async () => {
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: 'photo', app: 'photos', bytes: 10n })
    failDelete.add('photo')
    await expect(releaseObject(ctx, 'photo')).rejects.toThrow(
      'gateway unavailable',
    )
    failDelete.clear()
    pages.set(APP_NAMESPACE.photos, [[aged('photo', OLD)]])

    const summary = await deleteUnclaimedObjects(ctx, { now: NOW })

    expect(deleted).toEqual(['photo'])
    expect(summary).toEqual({ deleted: 1, failed: 0 })
  })

  it('counts a failed delete and keeps going', async () => {
    pages.set(APP_NAMESPACE.cinema, [[aged('stuck', OLD), aged('orphan', OLD)]])
    failDelete.add('stuck')
    const errors: unknown[] = []

    const summary = await deleteUnclaimedObjects(ctx, {
      now: NOW,
      onError: (err) => errors.push(err),
    })

    expect(deleted).toEqual(['orphan'])
    expect(summary).toEqual({ deleted: 1, failed: 1 })
    expect(errors).toHaveLength(1)
  })

  it('is registered as an hourly Portal worker that reports what it deleted', async () => {
    pages.set(APP_NAMESPACE.arcade, [[aged('orphan', OLD)]])
    const worker = workerDefinitions(await loadModules()).find(
      (w) => w.id === STORAGE_UNCLAIMED_WORKER_ID,
    )
    expect(worker?.schedule).toBe('Every 1 hour (48h grace period)')
    expect(
      await worker!.run(ctx, {
        ignoreGracePeriod: false,
        allowLargeSweep: false,
        actor: SYSTEM_ACTOR,
        trigger: 'manual',
      }),
    ).toBe('Deleted 1 unclaimed object')
    expect(deleted).toEqual(['orphan'])
  })
})
