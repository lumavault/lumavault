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
})
