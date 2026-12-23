import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { detectPlaybackCapabilities } from '#/components/player/capabilities'
import Hls from 'hls.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('detectPlaybackCapabilities', () => {
  it.each([
    ['hls.js alone', '', true, ['hls']],
    ['native HLS alone', 'maybe', false, ['hls']],
    ['both', 'maybe', true, ['hls']],
    ['neither', '', false, []],
  ] as const)(
    'lists the containers for a browser with %s',
    (_name, nativeAnswer, hlsJs, containers) => {
      vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
        (type) =>
          type === 'application/vnd.apple.mpegurl' ? nativeAnswer : '',
      )
      vi.spyOn(Hls, 'isSupported').mockReturnValue(hlsJs)

      expect(detectPlaybackCapabilities().containers).toEqual(containers)
    },
  )

  // A browser whose MediaSource decodes the given codecs, on a screen that may show HDR.
  function browser(codecs: string[], hdrScreen: boolean) {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe')
    vi.spyOn(Hls, 'getMediaSource').mockReturnValue({
      isTypeSupported: (type: string) =>
        codecs.some((codec) => type.includes(codec)),
    } as unknown as typeof MediaSource)
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: hdrScreen && query === '(dynamic-range: high)',
        }) as MediaQueryList,
    )
  }

  it('reports only codecs MediaSource decodes, not what the video element claims', () => {
    browser(['avc1', 'mp4a'], false)
    expect(detectPlaybackCapabilities()).toMatchObject({
      videoCodecs: ['h264'],
      audioCodecs: ['aac'],
      hdr: false,
      dolbyVision: false,
    })
  })

  it('needs 10-bit 4K HEVC decoding to report HEVC', () => {
    browser(['avc1', 'hvc1.1.6.L120'], false)
    expect(detectPlaybackCapabilities().videoCodecs).toEqual(['h264'])
    browser(['avc1', 'hvc1.2.4.L153'], false)
    expect(detectPlaybackCapabilities().videoCodecs).toEqual(['h264', 'hevc'])
  })

  it('reports HDR on an HDR screen, and Dolby Vision where the browser decodes it', () => {
    browser(['avc1', 'hvc1', 'dvh1.05'], true)
    expect(detectPlaybackCapabilities()).toMatchObject({
      hdr: true,
      dolbyVision: true,
    })
  })

  it('asks the video element where there is no MediaSource, as on an older iPhone', () => {
    browser([], false)
    vi.spyOn(Hls, 'getMediaSource').mockReturnValue(undefined)
    expect(detectPlaybackCapabilities().videoCodecs).toContain('hevc')
  })

  it('caps at 4K until there is a quality menu', () => {
    browser(['avc1'], false)
    expect(detectPlaybackCapabilities().maxQuality).toBe(
      QualityTier.QUALITY_TIER_4K,
    )
  })
})
