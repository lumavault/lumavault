// Reads a title's I-frame playlist and turns one fragment's keyframe into a preview image with
// WebCodecs, fetching only the init header and that fragment's I-frame byte range.

import { readFirstSample, readVideoConfig } from './fmp4'

const ATTRIBUTE_PATTERN = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g

interface ByteRange {
  url: string
  offset: number
  length: number
}

interface Fragment extends ByteRange {
  start: number
}

export interface IFrameSource {
  config: VideoDecoderConfig
  fragments: Fragment[]
}

function attributes(line: string): Map<string, string> {
  const out = new Map<string, string>()
  const list = line.slice(line.indexOf(':') + 1)
  for (const [, name, value] of list.matchAll(ATTRIBUTE_PATTERN)) {
    out.set(name!, value!.replace(/^"|"$/g, ''))
  }
  return out
}

// A length@offset byte range; a missing offset follows the previous range.
function byteRange(
  value: string,
  url: string,
  previousEnd: number,
): ByteRange | null {
  const [length, offset] = value.split('@')
  const range = {
    url,
    offset: offset === undefined ? previousEnd : Number(offset),
    length: Number(length),
  }
  return Number.isSafeInteger(range.offset) &&
    Number.isSafeInteger(range.length) &&
    range.length > 0
    ? range
    : null
}

// The I-frame playlist with the lowest bandwidth, so a hover fetches the fewest bytes.
function iframePlaylistUrl(master: string, masterUrl: string): string | null {
  let best: { url: string; bandwidth: number } | null = null
  for (const line of master.split(/\r?\n/)) {
    if (!line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) continue
    const attrs = attributes(line)
    const uri = attrs.get('URI')
    const bandwidth = Number(attrs.get('BANDWIDTH') ?? Infinity)
    if (uri && (!best || bandwidth < best.bandwidth)) {
      best = { url: new URL(uri, masterUrl).href, bandwidth }
    }
  }
  return best?.url ?? null
}

function parseIFramePlaylist(text: string, playlistUrl: string) {
  let init: ByteRange | null = null
  const fragments: Fragment[] = []
  let duration: number | null = null
  let range: string | null = null
  let start = 0
  let previousEnd = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = attributes(line)
      const uri = attrs.get('URI')
      const value = attrs.get('BYTERANGE')
      init =
        uri && value
          ? byteRange(value, new URL(uri, playlistUrl).href, 0)
          : null
    } else if (line.startsWith('#EXTINF:')) {
      duration = Number.parseFloat(line.slice('#EXTINF:'.length))
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      range = line.slice('#EXT-X-BYTERANGE:'.length)
    } else if (line !== '' && !line.startsWith('#')) {
      const url = new URL(line, playlistUrl).href
      const parsed = range ? byteRange(range, url, previousEnd) : null
      if (parsed && duration !== null && duration >= 0) {
        fragments.push({ ...parsed, start })
        start += duration
        previousEnd = parsed.offset + parsed.length
      }
      duration = null
      range = null
    }
  }
  return init && fragments.length > 0 ? { init, fragments } : null
}

/** Finds the fragment a time falls in: the last one starting at or before it. */
export function fragmentAt(fragments: Fragment[], seconds: number): number {
  let low = 0
  let high = fragments.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (fragments[mid]!.start <= seconds) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return low
}

// A request the server answered wrongly. Only a server error is worth trying again.
class ResponseError extends Error {
  constructor(readonly status: number) {
    super(`preview request failed: ${status}`)
  }
}

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new ResponseError(response.status)
  }
  return response.text()
}

// Refuses a server that ignores the Range header, so a hover never downloads a whole file.
async function fetchRange(
  range: ByteRange,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const last = range.offset + range.length - 1
  const response = await fetch(range.url, {
    headers: { Range: `bytes=${range.offset}-${last}` },
    signal,
  })
  if (response.status !== 206) {
    await response.body?.cancel()
    throw new ResponseError(response.status)
  }
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Reads the master, its I-frame playlist and the init header, then checks the browser can
 * decode the codec. Resolves null when the title or the browser cannot show previews, and
 * rejects on a network or server error, which a later hover may retry.
 */
export async function loadIFrameSource(
  masterUrl: string,
  signal: AbortSignal,
): Promise<IFrameSource | null> {
  try {
    return await readIFrameSource(masterUrl, signal)
  } catch (error) {
    if (error instanceof ResponseError && error.status < 500) return null
    throw error
  }
}

async function readIFrameSource(
  masterUrl: string,
  signal: AbortSignal,
): Promise<IFrameSource | null> {
  const playlistUrl = iframePlaylistUrl(
    await fetchText(masterUrl, signal),
    masterUrl,
  )
  if (!playlistUrl) return null
  const playlist = parseIFramePlaylist(
    await fetchText(playlistUrl, signal),
    playlistUrl,
  )
  if (!playlist) return null
  const video = readVideoConfig(await fetchRange(playlist.init, signal))
  if (!video) return null
  const config: VideoDecoderConfig = { ...video, optimizeForLatency: true }
  const { supported } = await VideoDecoder.isConfigSupported(config)
  return supported ? { config, fragments: playlist.fragments } : null
}

// Closes the decoder and any frame it made on every path, since browsers hold few decoders.
async function decodeKeyframe(
  config: VideoDecoderConfig,
  data: Uint8Array,
): Promise<VideoFrame> {
  const decoded: { frame: VideoFrame | null } = { frame: null }
  const decoder = new VideoDecoder({
    output: (output) => {
      decoded.frame?.close()
      decoded.frame = output
    },
    error: () => {},
  })
  try {
    decoder.configure(config)
    decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }))
    await decoder.flush()
  } catch (error) {
    decoded.frame?.close()
    throw error
  } finally {
    if (decoder.state !== 'closed') decoder.close()
  }
  if (!decoded.frame) throw new Error('no frame')
  return decoded.frame
}

// Draws the frame letterboxed onto the canvas and returns the result for the cache.
function drawFitted(
  canvas: HTMLCanvasElement,
  frame: VideoFrame,
): ImageData | null {
  const context = canvas.getContext('2d')
  if (!context) return null
  const scale = Math.min(
    canvas.width / frame.displayWidth,
    canvas.height / frame.displayHeight,
  )
  const width = frame.displayWidth * scale
  const height = frame.displayHeight * scale
  context.fillStyle = 'black'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(
    frame,
    (canvas.width - width) / 2,
    (canvas.height - height) / 2,
    width,
    height,
  )
  return context.getImageData(0, 0, canvas.width, canvas.height)
}

/**
 * Fetches one fragment's I-frame range, decodes its keyframe and draws it onto the canvas.
 * Returns the drawn image, or null when the range holds no readable sample.
 */
export async function drawFragment(
  source: IFrameSource,
  index: number,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
): Promise<ImageData | null> {
  const fragment = source.fragments[index]!
  const range = await fetchRange(fragment, signal)
  const sample = readFirstSample(range, fragment.offset)
  if (!sample || signal.aborted) return null
  const frame = await decodeKeyframe(source.config, sample)
  try {
    return signal.aborted ? null : drawFitted(canvas, frame)
  } finally {
    frame.close()
  }
}
