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
})
