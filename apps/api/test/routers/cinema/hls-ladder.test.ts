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
