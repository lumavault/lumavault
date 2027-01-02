import { LumaVaultClient } from '@lumavault/sdk'
import { scenarios } from '#/seed/index'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-playable seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('playable')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('stores one movie with its copies, and a second run changes nothing', async () => {
    await scenarios['cinema-playable'](stack.ctx)
    await scenarios['cinema-playable'](stack.ctx)

    const db = new pg.Client({ connectionString: stack.ctx.databaseUrl })
    await db.connect()
    const { rows } = await db.query<{ object_id: string }>(
      `select object_id from cinema.video_variants
       union all select object_id from cinema.audio_tracks`,
    )
    await db.end()
    expect(rows).toHaveLength(4)
    const gateway = new LumaVaultClient({
      baseUrl: stack.ctx.gatewayUrl,
      serviceKey: stack.ctx.serviceKey,
    })
    for (const { object_id } of rows) {
      expect((await gateway.get(object_id)).sizeBytes).toBeGreaterThan(0)
    }
  }, 240_000)

  it('stores a two-language movie whose main audio is not its default track', async () => {
    await scenarios['cinema-main-audio'](stack.ctx)

    const db = new pg.Client({ connectionString: stack.ctx.databaseUrl })
    await db.connect()
    const { rows } = await db.query(
      `select a.language, a.is_default, t.language as main
       from cinema.title_audio t
       join cinema.movies m on m.tmdb_id = t.tmdb_id
       join cinema.media_files f on f.movie_id = m.id
       join cinema.audio_tracks a on a.media_file_id = f.id
       order by a.stream_index`,
    )
    await db.end()
    expect(rows).toEqual([
      { language: 'te', is_default: true, main: 'hi' },
      { language: 'hi', is_default: false, main: 'hi' },
    ])
  }, 240_000)

  it('stores a movie with one surround track that waits for a stereo fallback', async () => {
    await scenarios['cinema-surround'](stack.ctx)

    const db = new pg.Client({ connectionString: stack.ctx.databaseUrl })
    await db.connect()
    const { rows } = await db.query(
      `select a.language, a.codec, a.channels, a.stereo_fallback_object_id as fallback
       from cinema.audio_tracks a
       join cinema.media_files f on f.id = a.media_file_id
       join cinema.movies m on m.id = f.movie_id
       where m.title = 'Seed Surround'
       order by a.stream_index`,
    )
    await db.end()
    expect(rows).toEqual([
      { language: 'en', codec: 'eac3', channels: 6, fallback: null },
      { language: 'hi', codec: 'aac', channels: 2, fallback: null },
    ])
  }, 240_000)
})
