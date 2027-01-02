// Builds small synthetic fragmented MP4 objects for HLS playlist and layout tests.

export function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(...payload)
  const out = new Uint8Array(8 + body.byteLength)
  new DataView(out.buffer).setUint32(0, out.byteLength, false)
  out.set(Buffer.from(type, 'latin1'), 4)
  out.set(body, 8)
  return out
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

export function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values)
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2)
  new DataView(out.buffer).setUint16(0, value, false)
  return out
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value >>> 0, false)
  return out
}

/** A visual sample entry of the given fourcc and size, with its config boxes after it. */
export function visualEntry(
  type: string,
  width: number,
  height: number,
  ...children: Uint8Array[]
): Uint8Array {
  return box(
    type,
    new Uint8Array(6),
    u16(1),
    new Uint8Array(16),
    u16(width),
    u16(height),
    new Uint8Array(50),
    ...children,
  )
}

/** An audio sample entry (version 0) of the given fourcc, with its config boxes after it. */
export function audioEntry(
  type: string,
  ...children: Uint8Array[]
): Uint8Array {
  return box(type, new Uint8Array(6), u16(1), new Uint8Array(20), ...children)
}

/** An nclx colr box with the given transfer characteristics. */
export function colr(transfer: number): Uint8Array {
  return box(
    'colr',
    Buffer.from('nclx', 'latin1'),
    u16(9),
    u16(transfer),
    u16(9),
    bytes(0),
  )
}

/** An avcC box for the given profile, compatibility and level bytes. */
export function avcC(
  profile: number,
  compat: number,
  level: number,
): Uint8Array {
  return box('avcC', bytes(1, profile, compat, level, 0xff, 0xe0, 0x00))
}

/** An esds box for AAC at 48 kHz with the given audio object type and channels, up to 6. */
export function esds(objectType = 2, channels = 2): Uint8Array {
  const specific = bytes(
    0x05,
    2,
    (objectType << 3) | 0x01,
    0x80 | (channels << 3),
  )
  const config = concat(
    bytes(0x04, 13 + specific.byteLength, 0x40, 0x15, 0, 0, 0),
    new Uint8Array(8),
    specific,
  )
  const es = concat(bytes(0x03, 3 + config.byteLength, 0, 1, 0), config)
  return box('esds', new Uint8Array(4), es)
}

/** A moov holding one track of the given handler, timescale and sample entry. */
export function moov(
  handler: 'vide' | 'soun',
  timescale: number,
  entry: Uint8Array,
): Uint8Array {
  const mdhd = box(
    'mdhd',
    new Uint8Array(12),
    u32(timescale),
    new Uint8Array(8),
  )
  const hdlr = box(
    'hdlr',
    new Uint8Array(8),
    Buffer.from(handler, 'latin1'),
    new Uint8Array(13),
  )
  const stsd = box('stsd', new Uint8Array(4), u32(1), entry)
  const stbl = box('stbl', stsd)
  const minf = box('minf', stbl)
  return box('moov', box('trak', box('mdia', mdhd, hdlr, minf)))
}

export interface SyntheticFragment {
  offset: number
  length: number
  durationSeconds: number
  iframeLength: number
}

export interface SyntheticFmp4 {
  bytes: Uint8Array
  initLength: number
  fragments: SyntheticFragment[]
}

/**
 * An fMP4 with ftyp, the given moov and one moof and mdat per fragment. Each fragment lists
 * its sample durations and sizes; trun carries both and a data offset, as ffmpeg writes.
 */
export function buildFmp4(
  moovBox: Uint8Array,
  timescale: number,
  fragments: Array<{ durations: number[]; sizes: number[] }>,
): SyntheticFmp4 {
  const ftyp = box(
    'ftyp',
    Buffer.from('iso6\x00\x00\x02\x00iso6mp41', 'latin1'),
  )
  const initLength = ftyp.byteLength + moovBox.byteLength
  const parts = [ftyp, moovBox]
  const out: SyntheticFragment[] = []
  let cursor = initLength
  fragments.forEach(({ durations, sizes }, index) => {
    const tfhd = box('tfhd', u32(0x020000), u32(1))
    const trunBody = (dataOffset: number) =>
      box(
        'trun',
        u32(0x000301),
        u32(durations.length),
        u32(dataOffset),
        ...durations.flatMap((d, i) => [u32(d), u32(sizes[i]!)]),
      )
    const moofSize = 8 + 8 + tfhd.byteLength + trunBody(0).byteLength
    const moof = box('moof', box('traf', tfhd, trunBody(moofSize + 8)))
    const payload = sizes.reduce((sum, s) => sum + s, 0)
    const mdat = box('mdat', new Uint8Array(payload).fill(index + 1))
    out.push({
      offset: cursor,
      length: moof.byteLength + mdat.byteLength,
      durationSeconds: durations.reduce((sum, d) => sum + d, 0) / timescale,
      iframeLength: moof.byteLength + 8 + sizes[0]!,
    })
    parts.push(moof, mdat)
    cursor += moof.byteLength + mdat.byteLength
  })
  return { bytes: concat(...parts), initLength, fragments: out }
}

/** A 1280x720 H.264 High 3.1 SDR video fMP4 at timescale 24000. */
export function h264Fmp4(
  fragments: Array<{ durations: number[]; sizes: number[] }> = [
    { durations: [48_000], sizes: [4000] },
    { durations: [24_000, 24_000], sizes: [6000, 1000] },
  ],
): SyntheticFmp4 {
  const entry = visualEntry('avc1', 1280, 720, avcC(0x64, 0x00, 0x1f), colr(1))
  return buildFmp4(moov('vide', 24_000, entry), 24_000, fragments)
}

/** An AAC-LC audio fMP4 at timescale 48000, stereo unless told otherwise. */
export function aacFmp4(
  fragments: Array<{ durations: number[]; sizes: number[] }> = [
    { durations: [96_000], sizes: [500] },
    { durations: [96_000], sizes: [700] },
  ],
  channels = 2,
): SyntheticFmp4 {
  return buildFmp4(
    moov('soun', 48_000, audioEntry('mp4a', esds(2, channels))),
    48_000,
    fragments,
  )
}

/** A 5.1 E-AC-3 dec3 box as ffmpeg writes it, marked as Atmos when asked. */
export function dec3(atmos = false): Uint8Array {
  return box(
    'dec3',
    bytes(0x14, 0x00, 0x60, 0x0f, 0x00, ...(atmos ? [0x01, 0x10] : [])),
  )
}

/** A 5.1 E-AC-3 audio fMP4 at timescale 48000, at a higher bitrate than aacFmp4. */
export function eac3Fmp4(
  fragments: Array<{ durations: number[]; sizes: number[] }> = [
    { durations: [96_000], sizes: [2000] },
    { durations: [96_000], sizes: [3000] },
  ],
  atmos = false,
): SyntheticFmp4 {
  return buildFmp4(
    moov('soun', 48_000, audioEntry('ec-3', dec3(atmos))),
    48_000,
    fragments,
  )
}
