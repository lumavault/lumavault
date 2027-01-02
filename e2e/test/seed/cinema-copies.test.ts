import {
  CopyKind,
  StoredAudioKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-copies seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('copies')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds titles in every copy state, and a second run changes nothing', async () => {
    await scenarios['cinema-copies'](stack.ctx)
    await scenarios['cinema-copies'](stack.ctx)

    const { cinema, cinemaSources } = await signInSuperAdmin(stack.ctx)
    const stats = await cinemaSources.getCopyStats({})
    expect(stats.waitingTitles).toBe(1)
    expect(stats.uncheckedTitles).toBe(0)
    expect(stats.copyBytes).toBe(1170n * 1024n ** 2n)
    expect(stats.failed).toMatchObject([
      {
        displayTitle: 'Seed Failed Copies (2019)',
        kinds: [CopyKind.H264_720P, CopyKind.H264_480P],
      },
      { displayTitle: 'Seed Series S01E02', kinds: [CopyKind.H264_480P] },
    ])
    expect(stats.dolbyVision5Titles).toEqual(['Seed Dolby Vision 5 (2022)'])
    expect(stats.stereoFallbackWaitingTracks).toBe(2)
    expect(stats.stereoFallbackFailedTracks).toBe(1)

    const { files } = await cinema.listMediaFiles({})
    const audioKinds = async (filename: string) => {
      const file = files.find((f) => f.filename === filename)
      const { objects } = await cinemaSources.getMediaFileStorage({
        mediaFileId: file?.id,
      })
      return objects.flatMap(({ object }) =>
        object.case === 'audio' ? [object.value.kind] : [],
      )
    }
    const { TRACK, AAC_FALLBACK, STEREO_FALLBACK } = StoredAudioKind
    expect(await audioKinds('Seed.Copies.Made.2021.mkv')).toEqual([
      TRACK,
      AAC_FALLBACK,
      STEREO_FALLBACK,
      TRACK,
    ])
    expect(await audioKinds('Seed.Failed.Copies.2019.mkv')).toEqual([
      TRACK,
      AAC_FALLBACK,
      TRACK,
    ])
  }, 240_000)
})
