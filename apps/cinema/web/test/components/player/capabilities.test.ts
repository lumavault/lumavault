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
})
