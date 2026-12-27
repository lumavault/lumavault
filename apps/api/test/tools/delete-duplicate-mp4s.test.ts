import { createClient } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { listMediaFileObjectIds } from '#/data/cinema/media-file/get-media-file-objects.js'
import { listStoredMp4s } from '#/data/cinema/media-file/get-stored-mp4.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'
import {
  deleteDuplicateMp4,
  runDeleteDuplicateMp4s,
} from '#/tools/delete-duplicate-mp4s.js'
import { upgradeLowCopies } from '#/workers/cinema-sources-upgrade/index.js'
import {
  addEpisode,
  addFileWithObjects,
  addMovie,
  claimObject,
  releaseObject,
} from '#test/support/cinema-objects.js'
import { createTestContext, signUp } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let deletedObjects: string[]
let gatewayDown: boolean
let nextTmdbId = 1

const fakeGateway = {
  async delete(objectId: string) {
    if (gatewayDown) throw new Error('gateway is down')
    deletedObjects.push(objectId)
  },
} as unknown as StorageGateway

async function run(options: { delete: boolean }) {
  const lines: string[] = []
  const failed = await runDeleteDuplicateMp4s(ctx, {
    ...options,
    print: (line) => lines.push(line),
  })
  return { failed, output: lines.join('\n') }
}

/** A movie with an MP4 of 1000 bytes and every HLS piece, titled Movie and its TMDB ID. */
async function addDuplicate() {
  const movie = await addMovie(database, nextTmdbId++)
  const file = await addFileWithObjects(database, { movieId: movie.id })
  return { ...file, movieId: movie.id, title: movie.title }
}

async function mp4Of(mediaFileId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ objectId: cinemaMediaFiles.objectId })
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, mediaFileId))
  return row!.objectId
}

async function heldObjects(): Promise<string[]> {
  const rows = await ctx.db
    .select({ objectId: iamObjectClaims.objectId })
    .from(iamObjectClaims)
    .where(isNull(iamObjectClaims.releasedAt))
  return rows.map((r) => r.objectId).sort()
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database, { gateway: fakeGateway })
})

beforeEach(async () => {
  deletedObjects = []
  gatewayDown = false
  await ctx.db.delete(cinemaPendingReleases)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database?.drop()
})

describe('without --delete', () => {
  it('lists what would go and what stays, and changes nothing', async () => {
    const duplicate = await addDuplicate()
    const { episode } = await addEpisode(database, nextTmdbId++, 2)
    const noHls = await addFileWithObjects(database, { episodeId: episode.id })
    await ctx.db
      .delete(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, noHls.mediaFileId))
    const held = await heldObjects()

    const { output } = await run({ delete: false })

    expect(output).toContain('MP4s to delete: 1')
    expect(output).toContain(`  ${duplicate.title}, 0.0 GiB\n`)
    expect(output).toContain('MP4s to keep: 1')
    expect(output).toMatch(/Series \d+ S01E02, 0\.0 GiB: it has no HLS video/)
    expect(output).toContain('Nothing was deleted')
    expect(await mp4Of(duplicate.mediaFileId)).toBe(duplicate.mp4)
    expect(await heldObjects()).toEqual(held)
    expect(await ctx.db.select().from(cinemaPendingReleases)).toEqual([])
    expect(deletedObjects).toEqual([])
  })
})

describe('with --delete', () => {
  it('deletes only the MP4, and the title still plays with all its pieces', async () => {
    const file = await addDuplicate()
    const owned = await listMediaFileObjectIds(ctx.db, file.mediaFileId)
    const pieces = owned.filter((id) => id !== file.mp4).sort()
    // The video, two audio tracks, an AAC fallback and a subtitle.
    expect(pieces).toHaveLength(5)
    const before = await getCinemaLibraryStorage(ctx)

    const { failed, output } = await run({ delete: true })

    expect(failed).toBe(0)
    expect(output).toContain(`Deleted ${file.title}`)
    expect(deletedObjects).toEqual([file.mp4])
    expect(await heldObjects()).toEqual(pieces)
    expect(
      (await listMediaFileObjectIds(ctx.db, file.mediaFileId)).sort(),
    ).toEqual(pieces)
    expect(await ctx.db.select().from(cinemaPendingReleases)).toEqual([])
    const after = await getCinemaLibraryStorage(ctx)
    expect(before.usedBytes - after.usedBytes).toBe(1000n)

    const app = createApp(ctx, await loadModules())
    const viewer = await signUp(ctx, 'viewer@example.com')
    await ctx.db
      .update(user)
      .set({ role: SUPER_ADMIN_ROLE })
      .where(eq(user.id, viewer.id))
    const cinema = createClient(
      CinemaService,
      createConnectTransport({
        baseUrl: `http://api.test${RPC_PREFIX}`,
        fetch: async (input, init) => app.request(new Request(input, init)),
      }),
    )
    const playback = await cinema.getPlayback(
      {
        target: { target: { case: 'movieId', value: file.movieId } },
        capabilities: { containers: ['hls', 'mp4'] },
      },
      { headers: viewer.headers },
    )
    expect(playback.sources).toHaveLength(1)
    expect(playback.sources[0]!.url).toContain('/hls/')
    expect(playback.audioTracks).toHaveLength(2)
    expect(playback.subtitles).toHaveLength(1)
  })

  it.each([
    [
      'a file with no HLS video',
      'it has no HLS video',
      async (id: string) => {
        await ctx.db
          .delete(cinemaVideoVariants)
          .where(eq(cinemaVideoVariants.mediaFileId, id))
      },
    ],
    [
      'a file whose audio is only inside the MP4',
      'it has no audio track stored on its own',
      async (id: string) => {
        await ctx.db
          .update(cinemaAudioTracks)
          .set({ objectId: null, aacFallbackObjectId: null })
          .where(eq(cinemaAudioTracks.mediaFileId, id))
      },
    ],
    [
      'a file with one audio track only inside the MP4',
      'some of its audio tracks are only in the MP4',
      async (id: string) => {
        await ctx.db
          .insert(cinemaAudioTracks)
          .values({ mediaFileId: id, streamIndex: 2 })
      },
    ],
    [
      'a file whose HLS video was released',
      'some of its stored files are already released',
      async (_id: string, hls: string) => releaseObject(database, hls),
    ],
    [
      'a file whose audio fallback was released',
      'some of its stored files are already released',
      async (_id: string, _hls: string, fallback: string) =>
        releaseObject(database, fallback),
    ],
    [
      'a file whose HLS video waits to be released',
      'some of its stored files are already released',
      async (_id: string, hls: string) => {
        await ctx.db
          .insert(cinemaPendingReleases)
          .values({ objectId: hls, releaseAt: new Date() })
      },
    ],
  ])('keeps the MP4 of %s', async (_name, reason, breakHls) => {
    const file = await addDuplicate()
    await breakHls(file.mediaFileId, file.hls, file.fallback)

    const { output } = await run({ delete: true })

    expect(output).toContain(`${file.title}, 0.0 GiB: ${reason}`)
    expect(output).toContain('Deleted 0')
    expect(await mp4Of(file.mediaFileId)).toBe(file.mp4)
    expect(deletedObjects).toEqual([])
  })

  it('leaves out a file that never had an MP4', async () => {
    const [file] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({ objectId: null, filename: 'hls-only.mp4', container: 'mp4' })
      .returning()
    await ctx.db.insert(cinemaVideoVariants).values({
      mediaFileId: file!.id,
      objectId: await claimObject(database, 2000n),
    })

    const { output } = await run({ delete: true })

    expect(output).not.toContain('hls-only.mp4')
    expect(deletedObjects).toEqual([])
  })

  it('finds nothing left to delete on a second run', async () => {
    const file = await addDuplicate()
    await run({ delete: true })
    const held = await heldObjects()

    const second = await run({ delete: true })

    expect(second.output).toContain('MP4s to delete: 0')
    expect(deletedObjects).toEqual([file.mp4])
    expect(await heldObjects()).toEqual(held)
  })

  it('checks again at the moment it deletes', async () => {
    const file = await addDuplicate()
    // The HLS goes away after the listing found the MP4 to be a duplicate.
    expect(await listStoredMp4s(ctx.db)).toMatchObject([
      { hasHlsVideo: true, hasStoredAudio: true, hasReleasedObject: false },
    ])
    await releaseObject(database, file.hls)

    expect(await deleteDuplicateMp4(ctx, file.mediaFileId)).toBeNull()
    expect(await mp4Of(file.mediaFileId)).toBe(file.mp4)
    expect(deletedObjects).toEqual([])
  })

  it('leaves a failed delete to the upgrade worker, and goes on with the rest', async () => {
    const files = [await addDuplicate(), await addDuplicate()]
    const mp4s = files.map((f) => f.mp4).sort()
    gatewayDown = true

    const { failed, output } = await run({ delete: true })

    expect(failed).toBe(2)
    expect(output).toContain('gateway is down')
    // The files no longer name the MP4s, so the queue has to.
    expect(await mp4Of(files[0]!.mediaFileId)).toBeNull()
    const pending = await ctx.db.select().from(cinemaPendingReleases)
    expect(pending.map((p) => p.objectId).sort()).toEqual(mp4s)

    gatewayDown = false
    await upgradeLowCopies(ctx)

    expect(deletedObjects.sort()).toEqual(mp4s)
    expect(await ctx.db.select().from(cinemaPendingReleases)).toEqual([])
  })
})
