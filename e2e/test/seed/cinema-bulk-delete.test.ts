import { MediaFileFilter } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-bulk-delete seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('bulkdel')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds files that one batch call can delete, and a later run puts back what was deleted', async () => {
    await scenarios['cinema-bulk-delete'](stack.ctx)
    await scenarios['cinema-bulk-delete'](stack.ctx)

    const { cinema } = await signInSuperAdmin(stack.ctx)
    const unmatched = await cinema.listMediaFiles({
      filter: MediaFileFilter.UNMATCHED,
    })
    expect(unmatched.files).toHaveLength(4)
    const all = await cinema.listMediaFiles({})
    expect(all.files).toHaveLength(10)

    const withSubtitles = unmatched.files.find((file) =>
      file.filename.endsWith('Unmatched.1.mkv'),
    )!
    const { tracks } = await cinema.listSubtitleTracks({
      mediaFileId: withSubtitles.id,
    })
    expect(tracks).toHaveLength(3)
    await cinema.deleteSubtitleTracks({
      subtitleTrackIds: tracks.map((track) => track.id),
    })
    expect(
      (await cinema.listSubtitleTracks({ mediaFileId: withSubtitles.id }))
        .tracks,
    ).toEqual([])

    const ids = unmatched.files.map((file) => file.id)
    const res = await cinema.deleteMediaFiles({ mediaFileIds: ids })
    expect(res.deletedMediaFileIds).toEqual(ids)
    expect(res.failures).toEqual([])
    expect((await cinema.listMediaFiles({})).files).toHaveLength(6)

    await scenarios['cinema-bulk-delete'](stack.ctx)
    expect((await cinema.listMediaFiles({})).files).toHaveLength(10)
    const restored = await cinema.listMediaFiles({
      filter: MediaFileFilter.UNMATCHED,
    })
    const again = restored.files.find((file) =>
      file.filename.endsWith('Unmatched.1.mkv'),
    )!
    expect(
      (await cinema.listSubtitleTracks({ mediaFileId: again.id })).tracks,
    ).toHaveLength(3)
  }, 240_000)
})
