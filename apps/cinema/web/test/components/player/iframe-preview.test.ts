import {
  fragmentAt,
  loadIFrameSource,
} from '#/components/player/iframe-preview'
import { h264Fmp4 } from '#test/support/fmp4'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MASTER_URL = 'https://api.test/hls/f1/master.m3u8?sig=a'
const PLAYLIST_URL = 'https://api.test/hls/f1/objects/o1/iframes.m3u8?sig=b'
const fmp4 = h264Fmp4()

function master(...uris: string[]) {
  return ['#EXTM3U', ...uris].join('\n')
}

function serve(files: Record<string, string>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string> | undefined)?.Range
      if (range) {
        const [start, end] = range.slice(6).split('-').map(Number)
        return Promise.resolve(
          new Response(fmp4.bytes.slice(start, end! + 1), { status: 206 }),
        )
      }
      return Promise.resolve(
        url in files
          ? new Response(files[url])
          : new Response(null, { status: 404 }),
      )
    }),
  )
}

function load() {
  return loadIFrameSource(MASTER_URL, new AbortController().signal)
}

beforeEach(() => {
  vi.stubGlobal('VideoDecoder', {
    isConfigSupported: (config: VideoDecoderConfig) =>
      Promise.resolve({ supported: true, config }),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('loadIFrameSource', () => {
  it('resolves relative links and follows byte ranges without an offset', async () => {
    const [first, second] = fmp4.fragments
    serve({
      [MASTER_URL]: master(
        '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="objects/o1/iframes.m3u8?sig=b"',
      ),
      [PLAYLIST_URL]: [
        '#EXTM3U',
        `#EXT-X-MAP:URI="../../../../gw/o1",BYTERANGE="${fmp4.initLength}@0"`,
        '#EXTINF:6.0,',
        `#EXT-X-BYTERANGE:${first!.length}@${first!.offset}`,
        'segment?t=1',
        '#EXTINF:4.0,',
        `#EXT-X-BYTERANGE:${second!.iframeLength}`,
        'segment?t=1',
      ].join('\n'),
    })

    const source = await load()

    expect(source?.config.codec).toBe('avc1.640028')
    expect(source?.fragments).toEqual([
      {
        url: 'https://api.test/hls/f1/objects/o1/segment?t=1',
        offset: first!.offset,
        length: first!.length,
        start: 0,
      },
      {
        url: 'https://api.test/hls/f1/objects/o1/segment?t=1',
        offset: second!.offset,
        length: second!.iframeLength,
        start: 6,
      },
    ])
  })

  it('resolves null without an I-frame stream', async () => {
    serve({ [MASTER_URL]: master('#EXT-X-STREAM-INF:BANDWIDTH=1', 'a.m3u8') })

    await expect(load()).resolves.toBeNull()
  })

  it('resolves null without an init header range', async () => {
    serve({
      [MASTER_URL]: master(
        `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="${PLAYLIST_URL}"`,
      ),
      [PLAYLIST_URL]: [
        '#EXTM3U',
        '#EXTINF:6.0,',
        '#EXT-X-BYTERANGE:10@0',
        's',
      ].join('\n'),
    })

    await expect(load()).resolves.toBeNull()
  })

  it('resolves null when the server refuses a request', async () => {
    serve({})

    await expect(load()).resolves.toBeNull()
  })

  it('rejects on a server error, so a later hover can retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))),
    )

    await expect(load()).rejects.toThrow('preview request failed: 503')
  })
})

describe('fragmentAt', () => {
  const fragments = [0, 6, 10].map((start) => ({
    url: 'u',
    offset: 0,
    length: 1,
    start,
  }))

  it('picks the last fragment starting at or before the time', () => {
    expect(fragmentAt(fragments, -1)).toBe(0)
    expect(fragmentAt(fragments, 0)).toBe(0)
    expect(fragmentAt(fragments, 5.9)).toBe(0)
    expect(fragmentAt(fragments, 6)).toBe(1)
    expect(fragmentAt(fragments, 99)).toBe(2)
  })
})
