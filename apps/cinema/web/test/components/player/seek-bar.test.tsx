import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SeekBar } from '#/components/player/seek-bar'
import { h264Fmp4 } from '#test/support/fmp4'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MASTER_URL = 'https://api.test/hls/f1/master.m3u8?exp=1&sig=a'
const SEGMENT_URL = 'https://gw.test/v1/objects/o1?ticket=t'
const fmp4 = h264Fmp4()

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000',
  'objects/o1/media.m3u8?sig=a',
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=900000,CODECS="avc1.640028",URI="objects/o2/iframes.m3u8?sig=b"',
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=300000,CODECS="avc1.640028",URI="objects/o1/iframes.m3u8?sig=c"',
].join('\n')

const IFRAMES = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-I-FRAMES-ONLY',
  `#EXT-X-MAP:URI="${SEGMENT_URL}",BYTERANGE="${fmp4.initLength}@0"`,
  ...fmp4.fragments.flatMap((fragment) => [
    `#EXTINF:${fragment.durationSeconds.toFixed(6)},`,
    `#EXT-X-BYTERANGE:${fragment.iframeLength}@${fragment.offset}`,
    SEGMENT_URL,
  ]),
  '#EXT-X-ENDLIST',
].join('\n')

interface FakeContext {
  fillStyle: string
  fillRect: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
  getImageData: ReturnType<typeof vi.fn>
  putImageData: ReturnType<typeof vi.fn>
}

class FakeVideoDecoder {
  static supported = true
  static configs: VideoDecoderConfig[] = []
  static chunks: Uint8Array[] = []
  state = 'unconfigured'

  static isConfigSupported(config: VideoDecoderConfig) {
    FakeVideoDecoder.configs.push(config)
    return Promise.resolve({ supported: FakeVideoDecoder.supported, config })
  }

  constructor(private init: VideoDecoderInit) {}

  configure() {
    this.state = 'configured'
  }

  decode(chunk: { data: Uint8Array }) {
    FakeVideoDecoder.chunks.push(chunk.data)
  }

  flush() {
    this.init.output({
      displayWidth: 1920,
      displayHeight: 800,
      close: vi.fn(),
    } as unknown as VideoFrame)
    return Promise.resolve()
  }

  close() {
    this.state = 'closed'
  }
}

class FakeEncodedVideoChunk {
  data: Uint8Array
  constructor(init: { data: Uint8Array }) {
    this.data = init.data
  }
}

let context: FakeContext
let fetchMock: ReturnType<typeof vi.fn>
let ignoreRange = false
let failMaster = false
let failRanges = false

function rangeRequests(): string[] {
  return fetchMock.mock.calls
    .map(([, init]) => (init as RequestInit | undefined)?.headers)
    .filter(Boolean)
    .map((headers) => (headers as Record<string, string>).Range!)
}

function respond(url: string, init?: RequestInit): Response {
  if (url === MASTER_URL) {
    return failMaster
      ? new Response(null, { status: 503 })
      : new Response(MASTER)
  }
  if (url === 'https://api.test/hls/f1/objects/o1/iframes.m3u8?sig=c') {
    return new Response(IFRAMES)
  }
  const range = (init?.headers as Record<string, string> | undefined)?.Range
  if (url === SEGMENT_URL && range) {
    if (failRanges && range !== `bytes=0-${fmp4.initLength - 1}`) {
      return new Response(null, { status: 403 })
    }
    if (ignoreRange) {
      return new Response(fmp4.bytes.slice(), { status: 200 })
    }
    const [start, end] = range.slice('bytes='.length).split('-').map(Number)
    return new Response(fmp4.bytes.slice(start, end! + 1), { status: 206 })
  }
  return new Response(null, { status: 404 })
}

function renderSeekBar(format: 'hls' | 'file' = 'hls') {
  render(
    <SeekBar
      previewSource={{ url: MASTER_URL, format }}
      currentTime={0}
      duration={10}
      bufferedEnd={0}
      onSeek={vi.fn()}
    />,
  )
  const seek = screen.getByRole('slider', { name: 'Seek' })
  vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    width: 1000,
  } as DOMRect)
  return seek
}

function canvas(): HTMLCanvasElement {
  return screen.getByTestId('seek-preview').querySelector('canvas')!
}

beforeEach(() => {
  ignoreRange = false
  failMaster = false
  failRanges = false
  FakeVideoDecoder.supported = true
  FakeVideoDecoder.configs = []
  FakeVideoDecoder.chunks = []
  context = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ cached: true })),
    putImageData: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  fetchMock = vi.fn((url: string, init?: RequestInit) =>
    Promise.resolve(respond(url, init)),
  )
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('VideoDecoder', FakeVideoDecoder)
  vi.stubGlobal('EncodedVideoChunk', FakeEncodedVideoChunk)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SeekBar I-frame previews', () => {
  it('decodes the keyframe of the hovered fragment from the lowest-bandwidth I-frame playlist', async () => {
    const seek = renderSeekBar()
    const fragment = fmp4.fragments[1]!

    fireEvent.pointerMove(seek, { clientX: 700 })

    await waitFor(() => expect(canvas()).not.toHaveClass('invisible'))
    expect(rangeRequests()).toEqual([
      `bytes=0-${fmp4.initLength - 1}`,
      `bytes=${fragment.offset}-${fragment.offset + fragment.iframeLength - 1}`,
    ])
    expect(FakeVideoDecoder.configs[0]).toMatchObject({
      codec: 'avc1.640028',
      codedWidth: 1920,
      codedHeight: 800,
    })
    expect(FakeVideoDecoder.chunks).toEqual([fragment.firstSample])
    // A 2.4:1 frame fits the 192x108 canvas as 192x80, with bars above and below.
    expect(context.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      14,
      192,
      80,
    )
  })

  it('shows a cached frame again without fetching it', async () => {
    const seek = renderSeekBar()
    fireEvent.pointerMove(seek, { clientX: 100 })
    await waitFor(() => expect(context.getImageData).toHaveBeenCalledTimes(1))
    fireEvent.pointerMove(seek, { clientX: 700 })
    await waitFor(() => expect(context.getImageData).toHaveBeenCalledTimes(2))

    fireEvent.pointerMove(seek, { clientX: 300 })

    await waitFor(() =>
      expect(context.putImageData).toHaveBeenCalledWith({ cached: true }, 0, 0),
    )
    expect(rangeRequests()).toHaveLength(3)
    expect(FakeVideoDecoder.chunks).toHaveLength(2)
  })

  it('shows no preview and fetches nothing without WebCodecs', () => {
    vi.stubGlobal('VideoDecoder', undefined)
    const seek = renderSeekBar()

    fireEvent.pointerMove(seek, { clientX: 700 })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(canvas()).toHaveClass('invisible')
  })

  it('shows no preview when the browser cannot decode the codec', async () => {
    FakeVideoDecoder.supported = false
    const seek = renderSeekBar()

    fireEvent.pointerMove(seek, { clientX: 700 })
    await waitFor(() => expect(FakeVideoDecoder.configs).toHaveLength(1))
    fireEvent.pointerMove(seek, { clientX: 100 })

    await waitFor(() => expect(rangeRequests()).toHaveLength(1))
    expect(FakeVideoDecoder.chunks).toHaveLength(0)
    expect(canvas()).toHaveClass('invisible')
  })

  it('refuses a server that answers a range with the whole file, and stops asking', async () => {
    ignoreRange = true
    const seek = renderSeekBar()

    fireEvent.pointerMove(seek, { clientX: 700 })
    await waitFor(() => expect(rangeRequests()).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    fireEvent.pointerMove(seek, { clientX: 100 })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(FakeVideoDecoder.configs).toHaveLength(0)
    expect(canvas()).toHaveClass('invisible')
  })

  it('hides the last frame when the next fragment fails', async () => {
    const seek = renderSeekBar()
    fireEvent.pointerMove(seek, { clientX: 100 })
    await waitFor(() => expect(canvas()).not.toHaveClass('invisible'))
    failRanges = true

    fireEvent.pointerMove(seek, { clientX: 700 })

    await waitFor(() => expect(canvas()).toHaveClass('invisible'))
  })

  it('loads the playlists again on the next hover after a failed request', async () => {
    failMaster = true
    const seek = renderSeekBar()
    fireEvent.pointerMove(seek, { clientX: 700 })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    failMaster = false

    fireEvent.pointerMove(seek, { clientX: 700 })

    await waitFor(() => expect(canvas()).not.toHaveClass('invisible'))
  })

  it('keeps the hidden-video preview for a file', () => {
    const createElement = vi.spyOn(document, 'createElement')
    const seek = renderSeekBar('file')

    fireEvent.pointerMove(seek, { clientX: 700 })

    expect(createElement).toHaveBeenCalledWith('video')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
