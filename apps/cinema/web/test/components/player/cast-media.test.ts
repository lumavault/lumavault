import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  loadOnTv,
  NO_CAST_MEDIA,
  tvCapabilities,
  tvQualityTiers,
  tvTarget,
  watchCastMedia,
  type CastMedia,
} from '#/components/player/cast-media'
import type { CastSession } from '#/components/player/cast-sender'
import { CAST_FALLBACK_ABILITIES } from '#/components/player/constants'
import type { ReceiverAbilities, StartingTracks } from '#/receiver/messages'
import {
  FAKE_TV_DURATION_SECONDS,
  fakeCastSender,
} from '#test/support/fake-cast-sender'
import { describe, expect, it } from 'vitest'

const AUTO = QualityTier.QUALITY_TIER_UNSPECIFIED
const UHD = QualityTier.QUALITY_TIER_4K
const FHD = QualityTier.QUALITY_TIER_1080P
const HD = QualityTier.QUALITY_TIER_720P

// A load that leaves the audio to the TV and shows no subtitles.
const NO_CHOICE: StartingTracks = { audio: null, text: null }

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

describe('tvQualityTiers', () => {
  it("offers the title's tiers up to the TV's largest picture", () => {
    expect(tvQualityTiers([UHD, FHD, HD], CAST_FALLBACK_ABILITIES)).toEqual([
      FHD,
      HD,
    ])
    expect(tvQualityTiers([UHD, FHD, HD], TV_4K)).toEqual([UHD, FHD, HD])
  })

  it('offers every tier while the TV has not said what it plays', () => {
    expect(tvQualityTiers([UHD, FHD], null)).toEqual([UHD, FHD])
  })
})

const PROGRESS_LINK =
  'https://api.test/api/cinema/progress/episode/e2?viewer=u1&exp=1&sig=s'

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
        progressUrl: PROGRESS_LINK,
      },
      { seconds: 42, tracks: NO_CHOICE },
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
    // Every page connected to the TV can read a load, and the link saves for one viewer.
    expect(JSON.stringify(tv.loads[0])).not.toContain('progress')
  })

  it('leaves out the line and the artwork a title does not have', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')

    await loadOnTv(
      sender.library,
      tv as unknown as CastSession,
      'movieId:m1',
      { url: 'https://api.test/master.m3u8', title: 'Dune', progressUrl: '' },
      { seconds: 0, tracks: NO_CHOICE },
    )

    const metadata = tv.loads[0]!.media.metadata!
    expect(metadata.title).toBe('Dune')
    expect(metadata).not.toHaveProperty('subtitle')
    expect(metadata).not.toHaveProperty('images')
  })

  it('carries the audio and subtitles to start with, and plays', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')
    const tracks: StartingTracks = {
      audio: { language: 'es' },
      text: { language: 'en', name: 'English (CC)' },
    }

    await loadOnTv(
      sender.library,
      tv as unknown as CastSession,
      'movieId:m1',
      { url: 'https://api.test/master.m3u8', title: 'Dune', progressUrl: '' },
      { seconds: 30, tracks },
    )

    expect(tv.loads[0]!.media.customData).toEqual({ key: 'movieId:m1', tracks })
    expect(tv.loads[0]!.autoplay).toBe(true)
  })

  it('loads a title without playing it when asked to start paused', async () => {
    const sender = fakeCastSender()
    const tv = sender.pickTv('Living Room TV')

    await loadOnTv(
      sender.library,
      tv as unknown as CastSession,
      'movieId:m1',
      { url: 'https://api.test/master.m3u8', title: 'Dune', progressUrl: '' },
      { seconds: 30, tracks: NO_CHOICE, paused: true },
    )

    expect(tv.loads[0]!.autoplay).toBe(false)
    expect(sender.tvPaused()).toBe(true)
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
        { url: 'https://api.test/master.m3u8', title: 'Dune', progressUrl: '' },
        { seconds: 0, tracks: NO_CHOICE },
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

    const playing = {
      ...NO_CAST_MEDIA,
      key: 'movieId:m1',
      duration: FAKE_TV_DURATION_SECONDS,
    }
    expect(changes).toEqual([
      { ...playing, currentTime: 500 },
      { ...playing, currentTime: 501 },
      { ...playing, currentTime: 501, paused: true },
    ])
  })

  it("follows the TV's own volume, loaded or not", () => {
    const { sender, changes } = watch()
    sender.pickTv('Living Room TV')

    sender.tvVolume(0.3, { muted: true, fixed: true })

    expect(changes.at(-1)).toEqual({
      ...NO_CAST_MEDIA,
      volume: 0.3,
      muted: true,
      canControlVolume: false,
    })
  })

  it('reports each change once, however many fields the TV updates', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.tvAt(500)
    sender.tvAt(500)

    expect(changes).toHaveLength(1)
  })

  it('says the title ended once the TV has played it through and dropped it', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })

    sender.tvUnloads()

    expect(changes.at(-1)).toEqual({ ...NO_CAST_MEDIA, ended: true })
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

  it("follows the TV's tracks and which of them are on", () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 754 })

    sender.tvLists([
      { trackId: 1, type: 'AUDIO', name: 'English (5.1)', language: 'en' },
      { trackId: 2, type: 'AUDIO', name: 'Spanish (5.1)', language: 'es' },
      { trackId: 3, type: 'TEXT', name: 'English', language: 'en' },
      {
        trackId: 4,
        type: 'TEXT',
        name: 'English (Forced)',
        language: 'en',
        roles: ['forced_subtitle'],
      },
    ])
    expect(changes.at(-1)!.tracks).toEqual({
      audio: [
        { id: 1, name: 'English (5.1)', language: 'en', forced: false },
        { id: 2, name: 'Spanish (5.1)', language: 'es', forced: false },
      ],
      text: [
        { id: 3, name: 'English', language: 'en', forced: false },
        { id: 4, name: 'English (Forced)', language: 'en', forced: true },
      ],
      activeIds: [1],
    })

    // A change of active tracks alone raises no event on Google's remote player.
    sender.tvActivates([2, 3])
    expect(changes.at(-1)!.tracks.activeIds).toEqual([2, 3])
  })

  it('keeps the same tracks object while only the position moves', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 754 })
    sender.tvLists([{ trackId: 1, type: 'AUDIO', language: 'en' }])
    const { tracks } = changes.at(-1)!

    sender.tvAt(760)

    expect(changes.at(-1)!.currentTime).toBe(760)
    expect(changes.at(-1)!.tracks).toBe(tracks)
  })

  it('has no tracks once the TV has dropped the title', () => {
    const { sender, changes } = watch()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 754 })
    sender.tvLists([{ trackId: 1, type: 'AUDIO', language: 'en' }])

    sender.tvUnloads()

    expect(changes.at(-1)!.tracks).toEqual({
      audio: [],
      text: [],
      activeIds: [],
    })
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

describe('tvTarget', () => {
  // A TV playing a title at a position, with the controls and shortcuts pointed at it.
  function playing(seconds: number, paused = false) {
    const watched = watch()
    watched.sender.rejoin('Living Room TV', {
      key: 'movieId:m1',
      seconds,
      paused,
    })
    return { ...watched, target: tvTarget(() => watched.remote) }
  }

  it('pauses and plays the TV', () => {
    const { sender, target, changes } = playing(500)

    target.togglePlay()
    expect(sender.tvPaused()).toBe(true)
    expect(changes.at(-1)!.paused).toBe(true)

    target.togglePlay()
    expect(sender.tvPaused()).toBe(false)
  })

  it('seeks the TV and shows the new position before the TV confirms it', () => {
    const { sender, target, changes } = playing(500)

    target.seekTo(1200)

    expect(sender.seeks).toEqual([1200])
    expect(changes.at(-1)!.currentTime).toBe(1200)
  })

  it('skips 10 seconds either way from where the TV is', () => {
    const { sender, target } = playing(500)

    target.seekBy(1)
    target.seekBy(-1)
    target.seekBy(-1)

    expect(sender.seeks).toEqual([510, 500, 490])
  })

  it("keeps a seek inside the title's length", () => {
    const { sender, target } = playing(5)

    target.seekBy(-1)
    target.seekTo(FAKE_TV_DURATION_SECONDS + 60)

    expect(sender.seeks).toEqual([0, FAKE_TV_DURATION_SECONDS])
  })

  it("sets the TV's volume and steps it by a tenth", () => {
    const { sender, target, changes } = playing(500)

    target.setVolume(0.4)
    expect(changes.at(-1)!.volume).toBe(0.4)
    target.changeVolume(1)
    target.changeVolume(-1)
    target.setVolume(3)

    expect(sender.volumes[0]).toBe(0.4)
    expect(sender.volumes[1]).toBeCloseTo(0.5)
    expect(sender.volumes[2]).toBeCloseTo(0.4)
    expect(sender.volumes[3]).toBe(1)
  })

  it('mutes and unmutes the TV', () => {
    const { sender, target, changes } = playing(500)

    target.toggleMute()
    expect(sender.tvMuted()).toBe(true)
    expect(changes.at(-1)!.muted).toBe(true)

    target.toggleMute()
    expect(sender.tvMuted()).toBe(false)
  })

  it('turns a silent TV up one step when asked to unmute it', () => {
    const { sender, target } = playing(500)
    sender.tvVolume(0)

    target.toggleMute()

    expect(sender.tvMuted()).toBe(false)
    expect(sender.volumes).toEqual([0.1])
  })

  it('turns a muted and silent TV up one step when asked to unmute it', () => {
    const { sender, target } = playing(500)
    sender.tvVolume(0, { muted: true })

    target.toggleMute()

    expect(sender.tvMuted()).toBe(false)
    expect(sender.volumes).toEqual([0.1])
  })

  it('unmutes a muted TV when the volume is raised', () => {
    const { sender, target } = playing(500)
    sender.tvVolume(0.5, { muted: true })

    target.changeVolume(1)

    expect(sender.tvMuted()).toBe(false)
    // A muted TV counts as silent, so one step up is one step from nothing.
    expect(sender.volumes.at(-1)).toBeCloseTo(0.1)
  })

  it("leaves alone a volume only the TV's own remote changes", () => {
    const { sender, target } = playing(500)
    sender.tvVolume(0.5, { fixed: true })

    target.setVolume(0.9)
    target.changeVolume(1)
    target.toggleMute()

    expect(sender.volumes).toEqual([])
    expect(sender.tvMuted()).toBe(false)
  })

  it('does nothing to play, pause or seek once the TV has dropped the title', () => {
    const { sender, target, remote } = playing(500)
    sender.tvUnloads()

    target.togglePlay()
    target.seekTo(100)
    target.seekBy(1)

    expect(sender.seeks).toEqual([])
    expect(sender.tvPaused()).toBe(false)
    expect(remote.player.currentTime).toBe(0)
  })

  it("does nothing before Google's library has loaded", () => {
    const target = tvTarget(() => null)

    expect(() => {
      target.togglePlay()
      target.seekTo(10)
      target.seekBy(1)
      target.setVolume(0.5)
      target.changeVolume(1)
      target.toggleMute()
    }).not.toThrow()
  })
})
