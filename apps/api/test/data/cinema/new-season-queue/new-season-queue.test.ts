import { createNewSeasonQueue } from '#/data/cinema/new-season-queue/create-new-season-queue.js'
import { getNewSeasonQueue } from '#/data/cinema/new-season-queue/get-new-season-queue.js'
import { user } from '#/db/schemas/auth.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await database.db.insert(user).values([
    { id: 'alice', name: 'Alice', email: 'alice@example.com' },
    { id: 'bob', name: 'Bob', email: 'bob@example.com' },
  ])
})

afterAll(async () => {
  await database?.drop()
})

describe('new season queue', () => {
  it('adds to what was queued for a viewer and series, each episode once', async () => {
    const { db } = database
    await createNewSeasonQueue(db, 'alice', 1396, [
      { seasonNumber: 5, episodeNumber: 1 },
    ])
    await createNewSeasonQueue(db, 'alice', 1396, [
      { seasonNumber: 6, episodeNumber: 1 },
      { seasonNumber: 5, episodeNumber: 2 },
      { seasonNumber: 5, episodeNumber: 1 },
    ])
    await createNewSeasonQueue(db, 'alice', 1396, [])

    expect(await getNewSeasonQueue(db, 'alice', 1396)).toEqual([
      { seasonNumber: 5, episodeNumber: 1 },
      { seasonNumber: 5, episodeNumber: 2 },
      { seasonNumber: 6, episodeNumber: 1 },
    ])
    expect(await getNewSeasonQueue(db, 'bob', 1396)).toEqual([])
    expect(await getNewSeasonQueue(db, 'alice', 2000)).toEqual([])
  })
})
