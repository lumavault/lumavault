import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import { upsertTitleAudio } from '#/data/cinema/title-audio/upsert-title-audio.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
})

afterAll(async () => {
  await database.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaTitleAudio)
})

const movie = { kind: 'movie' as const, tmdbId: 1 }
const series = { kind: 'series' as const, tmdbId: 1 }

describe('createTitleAudioIfNone', () => {
  it('saves the first language and when it was set, and ignores later ones', async () => {
    expect(await getTitleAudio(database.db, movie)).toBeNull()

    await createTitleAudioIfNone(database.db, movie, 'hi')
    const saved = await getTitleAudio(database.db, movie)
    expect(saved).toMatchObject({ language: 'hi', setAt: expect.any(Date) })

    await createTitleAudioIfNone(database.db, movie, 'ja')
    expect(await getTitleAudio(database.db, movie)).toEqual(saved)
  })

  it('keeps a movie and a show with the same TMDB ID apart', async () => {
    await createTitleAudioIfNone(database.db, movie, 'hi')
    expect(await getTitleAudio(database.db, series)).toBeNull()

    await createTitleAudioIfNone(database.db, series, 'ja')
    expect((await getTitleAudio(database.db, movie))?.language).toBe('hi')
    expect((await getTitleAudio(database.db, series))?.language).toBe('ja')
  })

  it('gives both of two overlapping first saves the one that got there first', async () => {
    let second: Promise<string | undefined> | undefined
    await database.db.transaction(async (tx) => {
      await createTitleAudioIfNone(tx, movie, 'hi')
      // Starts while the first save is not committed yet, so its insert has to wait.
      second = database.db.transaction(async (other) => {
        await createTitleAudioIfNone(other, movie, 'ja')
        return (await getTitleAudio(other, movie))?.language
      })
      const early = await Promise.race([
        second,
        new Promise((resolve) => setTimeout(resolve, 100, 'waiting')),
      ])
      expect(early).toBe('waiting')
    })

    expect(await second).toBe('hi')
    expect((await getTitleAudio(database.db, movie))?.language).toBe('hi')
  })
})

describe('upsertTitleAudio', () => {
  it('replaces the saved language and moves the time it was set, even to the same one', async () => {
    await upsertTitleAudio(database.db, movie, 'te')
    const first = await getTitleAudio(database.db, movie)

    await upsertTitleAudio(database.db, movie, 'hi')
    const second = await getTitleAudio(database.db, movie)
    expect(second?.language).toBe('hi')
    expect(second!.setAt.getTime()).toBeGreaterThan(first!.setAt.getTime())

    await upsertTitleAudio(database.db, movie, 'hi')
    const third = await getTitleAudio(database.db, movie)
    expect(third!.setAt.getTime()).toBeGreaterThan(second!.setAt.getTime())
    expect(await getTitleAudio(database.db, series)).toBeNull()
  })
})
