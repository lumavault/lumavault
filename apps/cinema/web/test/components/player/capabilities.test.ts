import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { detectPlaybackCapabilities } from '#/components/player/capabilities'
import Hls from 'hls.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('detectPlaybackCapabilities', () => {
  it('includes hls when Hls.isSupported() is true even without native canPlayType', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'video/mp4' ? 'probably' : ''),
    )
    vi.spyOn(Hls, 'isSupported').mockReturnValue(true)

    const caps = detectPlaybackCapabilities()
    expect(caps.containers).toEqual(['mp4', 'hls'])
  })

  it('does not duplicate hls when both native canPlayType and Hls.isSupported() are true', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) =>
        type === 'video/mp4' || type === 'application/vnd.apple.mpegurl'
          ? 'probably'
          : '',
    )
    vi.spyOn(Hls, 'isSupported').mockReturnValue(true)

    const caps = detectPlaybackCapabilities()
    expect(caps.containers).toEqual(['mp4', 'hls'])
  })

  it('omits hls when neither native canPlayType nor Hls.isSupported() is true', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'video/mp4' ? 'probably' : ''),
    )
    vi.spyOn(Hls, 'isSupported').mockReturnValue(false)

    const caps = detectPlaybackCapabilities()
    expect(caps.containers).toEqual(['mp4'])
  })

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
