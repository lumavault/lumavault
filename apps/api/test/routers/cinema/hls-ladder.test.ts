import {
  planLadder,
  playsVideo,
  videoTier,
  type LadderVideo,
  type PlayerProfile,
} from '#/routers/cinema/hls-ladder.js'
import {
  APPLE_TV,
  CHROME_SDR,
  videoLayout,
  VIDEOS,
} from '#test/support/cinema-videos.js'
import { describe, expect, it } from 'vitest'

const COPIES = ['h264_1080p', 'h264_720p', 'h264_480p'] as const

function videos(...names: Array<keyof typeof VIDEOS>): LadderVideo[] {
  return names.map((name) => ({
    objectId: name,
    layout: videoLayout(VIDEOS[name]),
  }))
}

function rungs(
  stored: LadderVideo[],
  player: PlayerProfile,
  cap: Parameters<typeof planLadder>[2],
): string[] {
  return planLadder(stored, player, cap).videos.map((v) => v.objectId)
}

describe('playsVideo', () => {
  it('needs the codec, HDR for an HDR range and Dolby Vision for its own sample entry', () => {
    const hdr = videoLayout(VIDEOS.hevc_4k_hdr)
    const dolbyVision = videoLayout(VIDEOS.dolby_vision_5)
    expect(playsVideo(APPLE_TV, hdr)).toBe(true)
    expect(playsVideo({ ...APPLE_TV, hdr: false }, hdr)).toBe(false)
    expect(playsVideo({ ...APPLE_TV, videoCodecs: ['h264'] }, hdr)).toBe(false)
    expect(playsVideo(APPLE_TV, videoLayout(VIDEOS.av1_4k_hdr))).toBe(false)
    // Apple devices convert Dolby Vision for a standard-range screen.
    expect(playsVideo({ ...APPLE_TV, hdr: false }, dolbyVision)).toBe(true)
    expect(playsVideo({ ...APPLE_TV, dolbyVision: false }, dolbyVision)).toBe(
      false,
    )
    expect(playsVideo(APPLE_TV, undefined)).toBe(false)
  })
})

describe('videoTier', () => {
  it('names a wide 2560x1080 video 1080p and an unread one nothing', () => {
    expect(
      videoTier(
        videoLayout({ codec: 'avc1.640032', width: 2560, height: 1080 }),
      ),
    ).toBe('1080p')
    expect(videoTier(undefined)).toBeNull()
  })
})

describe('planLadder', () => {
  const webDl = videos('hevc_4k_hdr', ...COPIES)
  const remux = videos('hevc_4k_hdr_remux', ...COPIES, 'hevc_4k_hdr')

  it('lists the qualities a device plays whatever the cap', () => {
    for (const cap of [null, '720p'] as const) {
      expect(planLadder(webDl, APPLE_TV, cap).tiers).toEqual([
        '4k',
        '1080p',
        '720p',
        '480p',
      ])
      expect(planLadder(webDl, CHROME_SDR, cap).tiers).toEqual([
        '1080p',
        '720p',
        '480p',
      ])
    }
  })

  it('gives an SDR browser the H.264 copies even at a 4K cap', () => {
    expect(rungs(webDl, CHROME_SDR, '4k')).toEqual([...COPIES])
  })

  it('keeps a remux and its 4K copy together at a 4K cap and leaves them below it', () => {
    expect(rungs(remux, APPLE_TV, '4k')).toEqual([
      'hevc_4k_hdr_remux',
      'hevc_4k_hdr',
    ])
    expect(rungs(remux, APPLE_TV, '1080p')).toEqual([...COPIES])
  })

  it('orders an H.264 original above its copies and caps them by tier', () => {
    const stored = videos('h264_4k', 'h264_480p', 'h264_720p', 'h264_1080p')
    expect(rungs(stored, CHROME_SDR, null)).toEqual(['h264_4k', ...COPIES])
    expect(rungs(stored, CHROME_SDR, '720p')).toEqual([
      'h264_720p',
      'h264_480p',
    ])
  })

  it('keeps an H.264 original on its own ladder when it also has a 4K HEVC copy', () => {
    const stored = [
      ...videos('h264_4k', ...COPIES),
      {
        objectId: 'hevc_4k_copy',
        layout: videoLayout({
          ...VIDEOS.hevc_1080p,
          width: 3840,
          height: 2160,
        }),
      },
    ]
    for (const cap of [null, '4k'] as const) {
      expect(rungs(stored, APPLE_TV, cap)).toEqual(['h264_4k', ...COPIES])
    }
  })

  it('uses the original ladder at a lower cap only when it has a copy of that tier', () => {
    const film = videos(
      'hevc_4k_hdr',
      ...COPIES,
      'hevc_1080p_hdr',
      'hevc_720p_hdr',
    )
    const hdrCopies = ['hevc_1080p_hdr', 'hevc_720p_hdr']
    expect(rungs(film, APPLE_TV, null)).toEqual(['hevc_4k_hdr', ...hdrCopies])
    expect(rungs(film, APPLE_TV, '4k')).toEqual(['hevc_4k_hdr', ...hdrCopies])
    expect(rungs(film, APPLE_TV, '1080p')).toEqual(hdrCopies)
    expect(rungs(film, APPLE_TV, '720p')).toEqual(['hevc_720p_hdr'])
    expect(rungs(film, APPLE_TV, '480p')).toEqual(['h264_480p'])
    for (const cap of [null, '4k', '1080p'] as const) {
      expect(rungs(film, CHROME_SDR, cap)).toEqual([...COPIES])
    }
    // A tier with both an HDR and a standard-range copy is listed once.
    expect(planLadder(film, APPLE_TV, null).tiers).toEqual([
      '4k',
      '1080p',
      '720p',
      '480p',
    ])

    // The original itself is no copy, so a 1080p HDR original leaves the cap to H.264.
    const smaller = videos('hevc_1080p_hdr', ...COPIES)
    expect(rungs(smaller, APPLE_TV, '1080p')).toEqual([...COPIES])
  })

  it('stays on an original the device plays on Auto until its largest H.264 copy exists', () => {
    const cases = [
      { original: 'hevc_1080p', largest: 'h264_1080p' },
      { original: 'hevc_1080p_hdr', largest: 'h264_1080p' },
      { original: 'hevc_720p_hdr', largest: 'h264_720p' },
      { original: 'hevc_4k_hdr', largest: 'h264_1080p' },
    ] as const
    for (const { original, largest } of cases) {
      const some = videos(original, 'h264_480p')
      expect(rungs(some, APPLE_TV, null)).toEqual([original])
      expect(rungs(some, APPLE_TV, '480p')).toEqual(['h264_480p'])
      const all = videos(original, 'h264_480p', largest)
      expect(rungs(all, APPLE_TV, null)).toEqual([largest, 'h264_480p'])
    }
    // An HDR original in H.264 gets no copy at its own size, so its 720p copy is the largest.
    const h264Hdr = {
      objectId: 'h264_1080p_hdr',
      layout: videoLayout({ ...VIDEOS.h264_1080p, videoRange: 'pq' }),
    }
    const small = [h264Hdr, ...videos('h264_480p')]
    expect(rungs(small, APPLE_TV, null)).toEqual(['h264_1080p_hdr'])
    expect(rungs([...small, ...videos('h264_720p')], APPLE_TV, null)).toEqual([
      'h264_720p',
      'h264_480p',
    ])
    // Chrome plays AV1 but not HDR on this screen, so it takes the copies there are.
    const av1 = videos('av1_4k_hdr', 'h264_480p')
    expect(rungs(av1, { ...CHROME_SDR, hdr: true }, null)).toEqual([
      'av1_4k_hdr',
    ])
    expect(rungs(av1, CHROME_SDR, null)).toEqual(['h264_480p'])
  })

  it('plays the original at a cap it fits under until its largest H.264 copy exists', () => {
    const film = videos('hevc_1080p', 'h264_480p')
    expect(rungs(film, APPLE_TV, '1080p')).toEqual(['hevc_1080p'])
    expect(rungs(film, APPLE_TV, '720p')).toEqual(['h264_480p'])
    expect(rungs(film, APPLE_TV, '480p')).toEqual(['h264_480p'])

    const small = videos('hevc_720p_hdr', 'h264_480p')
    expect(rungs(small, APPLE_TV, '1080p')).toEqual(['hevc_720p_hdr'])

    const copied = videos('hevc_1080p', 'h264_1080p', 'h264_480p')
    expect(rungs(copied, APPLE_TV, '1080p')).toEqual([
      'h264_1080p',
      'h264_480p',
    ])

    // A device that cannot play the original still gets the copy there is.
    const h264Only = { ...APPLE_TV, videoCodecs: ['h264'] }
    expect(rungs(film, h264Only, '1080p')).toEqual(['h264_480p'])
  })

  it('keeps a copy of another range out of the original ladder', () => {
    const stored = videos('hevc_4k_hdr', 'hevc_1080p')
    expect(rungs(stored, APPLE_TV, null)).toEqual(['hevc_4k_hdr'])
  })

  it('gives the original to a player that decodes only a copy of it on no ladder', () => {
    const hevcOnly = { ...APPLE_TV, videoCodecs: ['hevc'] }
    expect(rungs(videos('h264_4k', 'hevc_1080p'), hevcOnly, null)).toEqual([
      'h264_4k',
    ])
  })

  it('plays the smallest video when the cap is below every one', () => {
    expect(rungs(videos('h264_4k', 'h264_1080p'), CHROME_SDR, '480p')).toEqual([
      'h264_1080p',
    ])
  })

  it('gives the original to try when a title has no copies yet', () => {
    for (const name of ['hevc_4k_hdr', 'av1_4k_hdr', 'hevc_1080p'] as const) {
      for (const player of [APPLE_TV, CHROME_SDR]) {
        for (const cap of [null, '4k', '480p'] as const) {
          const ladder = planLadder(videos(name), player, cap)
          expect(ladder.videos.map((v) => v.objectId)).toEqual([name])
          expect(ladder.appleDevicesOnly).toBe(false)
        }
      }
    }
  })

  it('gives an original whose layout could not be read, and skips a copy like that', () => {
    const unread = { objectId: 'unread', layout: undefined }
    expect(rungs([unread], CHROME_SDR, '720p')).toEqual(['unread'])
    expect(planLadder([unread], CHROME_SDR, null)).toMatchObject({
      tiers: [],
      appleDevicesOnly: false,
    })
    expect(rungs([...videos('h264_1080p'), unread], CHROME_SDR, null)).toEqual([
      'h264_1080p',
    ])
  })

  it('marks Dolby Vision 5 as Apple only where it is not decoded and no copy stands in', () => {
    const original = videos('dolby_vision_5')
    expect(planLadder(original, APPLE_TV, null).appleDevicesOnly).toBe(false)
    expect(planLadder(original, CHROME_SDR, null).appleDevicesOnly).toBe(true)
    expect(
      planLadder(videos('dolby_vision_5', 'h264_1080p'), CHROME_SDR, null),
    ).toMatchObject({ appleDevicesOnly: false, tiers: ['1080p'] })
  })
})
