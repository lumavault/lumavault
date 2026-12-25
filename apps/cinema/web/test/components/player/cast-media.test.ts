import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  loadOnTv,
  NO_CAST_MEDIA,
  tvCapabilities,
  watchCastMedia,
  type CastMedia,
} from '#/components/player/cast-media'
import type { CastSession } from '#/components/player/cast-sender'
import { CAST_FALLBACK_ABILITIES } from '#/components/player/constants'
import type { ReceiverAbilities } from '#/receiver/messages'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import { describe, expect, it } from 'vitest'

const AUTO = QualityTier.QUALITY_TIER_UNSPECIFIED

const TV_4K: ReceiverAbilities = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: true,
  maxWidth: 3840,
  maxHeight: 2160,
}

function watch() {
  const sender = fakeCastSender()
  const changes: CastMedia[] = []
  const remote = watchCastMedia(sender.library, (media) => changes.push(media))
  return { sender, remote, changes }
}

describe('tvCapabilities', () => {
  it("asks for what the TV decodes, with AAC audio whatever the browser's own list", () => {
    expect(tvCapabilities(TV_4K, AUTO)).toEqual({
      videoCodecs: ['h264', 'hevc'],
      audioCodecs: ['aac'],
      containers: ['hls'],
      maxHeight: 2160,
      hdr: true,
      dolbyVision: true,
      maxQuality: QualityTier.QUALITY_TIER_4K,
    })
  })

  it.each([
    ['a 1080p TV caps Auto', 1920, 1080, AUTO, QualityTier.QUALITY_TIER_1080P],
    [
      'a 1080p TV caps a 4K choice',
      1920,
      1080,
      QualityTier.QUALITY_TIER_4K,
      QualityTier.QUALITY_TIER_1080P,
    ],
    [
      'a lower choice of the viewer stays',
      3840,
      2160,
      QualityTier.QUALITY_TIER_480P,
      QualityTier.QUALITY_TIER_480P,
    ],
    ['a 720p TV caps Auto', 1280, 720, AUTO, QualityTier.QUALITY_TIER_720P],
  ])('%s', (_name, maxWidth, maxHeight, viewerCap, expected) => {
    expect(
      tvCapabilities({ ...TV_4K, maxWidth, maxHeight }, viewerCap)?.maxQuality,
    ).toBe(expected)
  })

  it('asks for H.264 up to 1080p for a TV that never said what it plays', () => {
    expect(tvCapabilities(CAST_FALLBACK_ABILITIES, AUTO)).toMatchObject({
      videoCodecs: ['h264'],
      audioCodecs: ['aac'],
      hdr: false,
      dolbyVision: false,
      maxQuality: QualityTier.QUALITY_TIER_1080P,
    })
  })

  it('has nothing to ask for when the TV decodes none of the codecs', () => {
    expect(
      tvCapabilities(
        { ...TV_4K, videoCodecs: [], maxWidth: 0, maxHeight: 0 },
        AUTO,
      ),
    ).toBeNull()
  })
})

describe('loadOnTv', () => {
  it('loads the link at the position with the title, the line under it and the artwork', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')

    await loadOnTv(
      sender.library,
      tv as unknown as CastSession,
      'episodeId:e2',
      {
        url: 'https://api.test/master.m3u8?sig=1',
        title: 'Andor',
        subtitle: 'S1 E2 That Would Be Me',
        imageUrl: 'https://art.test/s1/poster',
      },
      42,
    )

    expect(tv.loads).toHaveLength(1)
    expect(tv.loads[0]).toMatchObject({
      currentTime: 42,
      media: {
        contentId: 'https://api.test/master.m3u8?sig=1',
        contentType: 'application/x-mpegurl',
        customData: { key: 'episodeId:e2' },
        metadata: {
          metadataType: 0,
          title: 'Andor',
          subtitle: 'S1 E2 That Would Be Me',
          images: [{ url: 'https://art.test/s1/poster' }],
        },
      },
    })
  })

  it('leaves out the line and the artwork a title does not have', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')

    await loadOnTv(
      sender.library,
      tv as unknown as CastSession,
      'movieId:m1',
      { url: 'https://api.test/master.m3u8', title: 'Dune' },
      0,
    )

    const metadata = tv.loads[0]!.media.metadata!
    expect(metadata.title).toBe('Dune')
    expect(metadata).not.toHaveProperty('subtitle')
    expect(metadata).not.toHaveProperty('images')
  })

  it('rejects when the TV refuses the load', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')
    tv.refuseLoads()

    await expect(
      loadOnTv(
        sender.library,
        tv as unknown as CastSession,
        'movieId:m1',
        { url: 'https://api.test/master.m3u8', title: 'Dune' },
        0,
      ),
    ).rejects.toBe('load_media_failed')
  })
})

describe('watchCastMedia', () => {
  it('hands back the remote player and its controller', () => {
    const { remote } = watch()

    expect(remote.player.isMediaLoaded).toBe(false)
    expect(remote.controller).toBeDefined()
  })

  it("follows the TV's title, position and pause", () => {
    const { sender, changes } = watch()

    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })
    sender.tvAt(501)
    sender.tvAt(501, true)

    expect(changes).toEqual([
      { key: 'movieId:m1', currentTime: 500, paused: false, failed: false },
      { key: 'movieId:m1', currentTime: 501, paused: false, failed: false },
      { key: 'movieId:m1', currentTime: 501, paused: true, failed: false },
    ])
  })

  it('reports each change once, however many fields the TV updates', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.tvAt(500)
    sender.tvAt(500)

    expect(changes).toHaveLength(1)
  })

  it('has nothing loaded once the TV drops the title', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.tvUnloads()

    expect(changes.at(-1)).toEqual(NO_CAST_MEDIA)
  })

  it('says so when the TV gives up on the title with an error', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.tvFails()

    expect(changes.at(-1)).toEqual({ ...NO_CAST_MEDIA, failed: true })
  })

  it('does not call the end of a cast a failure', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.stop()

    expect(changes.at(-1)).toEqual(NO_CAST_MEDIA)
  })

  it('names media that carries no key by its link', async () => {
    const { sender, remote, changes } = watch()
    const tv = sender.pickTv('Living Room TV')

    // Loaded by something other than this app, such as Google's Cast Command and Control tool.
    const { MediaInfo, LoadRequest } = sender.library.chromeCast.media
    await (tv as unknown as CastSession).loadMedia(
      new LoadRequest(new MediaInfo('https://elsewhere.test/a.m3u8', 'x')),
    )

    expect(remote.player.isMediaLoaded).toBe(true)
    expect(changes.at(-1)!.key).toBe('https://elsewhere.test/a.m3u8')
  })
})
