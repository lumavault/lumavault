// Builds small synthetic fragmented MP4 pieces for the seek preview's fMP4 reader tests.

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

export function u16(value: number): Uint8Array {
  const out = new Uint8Array(2)
  new DataView(out.buffer).setUint16(0, value, false)
  return out
}

export function u32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value >>> 0, false)
  return out
}

export function u64(value: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(value), false)
  return out
}

function fourcc(type: string): Uint8Array {
  return Uint8Array.from(type, (char) => char.charCodeAt(0))
}

export function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(...payload)
  const out = new Uint8Array(8 + body.byteLength)
  new DataView(out.buffer).setUint32(0, out.byteLength, false)
  out.set(fourcc(type), 4)
  out.set(body, 8)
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

/** An avcC box for High profile level 4.0. */
export function avcC(): Uint8Array {
  return box('avcC', bytes(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00))
}

/** An hvcC box for Main 10 profile, Main tier, level 5.1. */
export function hvcC(): Uint8Array {
  return box(
    'hvcC',
    bytes(1, 0x02, 0x20, 0x00, 0x00, 0x00, 0x90, 0, 0, 0, 0, 0, 153),
    new Uint8Array(10),
  )
}

/** An av1C box for Main profile, level 5.0, Main tier, 10-bit. */
export function av1C(): Uint8Array {
  return box('av1C', bytes(0x81, 0x0c, 0x4c, 0x00))
}

/** A moov holding one track of the given handler and sample entry. */
export function moov(handler: 'vide' | 'soun', entry: Uint8Array): Uint8Array {
  const hdlr = box(
    'hdlr',
    new Uint8Array(8),
    fourcc(handler),
    new Uint8Array(13),
  )
  const stsd = box('stsd', new Uint8Array(4), u32(1), entry)
  const minf = box('minf', box('stbl', stsd))
  return box('moov', box('trak', box('mdia', hdlr, minf)))
}

export interface SyntheticFragment {
  offset: number
  length: number
  durationSeconds: number
  iframeLength: number
  // The bytes of the first sample, filled with the fragment's number.
  firstSample: Uint8Array
}

export interface SyntheticFmp4 {
  bytes: Uint8Array
  initLength: number
  fragments: SyntheticFragment[]
}

/**
 * An fMP4 with ftyp, the given moov and one moof and mdat per fragment at timescale 1000.
 * trun carries each sample's duration and size and a data offset from the moof, as ffmpeg
 * writes.
 */
export function buildFmp4(
  moovBox: Uint8Array,
  fragments: Array<{ durations: number[]; sizes: number[] }>,
): SyntheticFmp4 {
  const ftyp = box('ftyp', fourcc('iso6'), u32(0x200), fourcc('iso6mp41'))
  const initLength = ftyp.byteLength + moovBox.byteLength
  const parts = [ftyp, moovBox]
  const out: SyntheticFragment[] = []
  let cursor = initLength
  fragments.forEach(({ durations, sizes }, index) => {
    const tfhd = box('tfhd', u32(0x020000), u32(1))
    const trun = (dataOffset: number) =>
      box(
        'trun',
        u32(0x000301),
        u32(durations.length),
        u32(dataOffset),
        ...durations.flatMap((d, i) => [u32(d), u32(sizes[i]!)]),
      )
    const moofSize = 8 + 8 + tfhd.byteLength + trun(0).byteLength
    const moof = box('moof', box('traf', tfhd, trun(moofSize + 8)))
    const firstSample = new Uint8Array(sizes[0]!).fill(index + 1)
    const rest = new Uint8Array(sizes.slice(1).reduce((sum, s) => sum + s, 0))
    const mdat = box('mdat', firstSample, rest)
    out.push({
      offset: cursor,
      length: moof.byteLength + mdat.byteLength,
      durationSeconds: durations.reduce((sum, d) => sum + d, 0) / 1000,
      iframeLength: moof.byteLength + 8 + sizes[0]!,
      firstSample,
    })
    parts.push(moof, mdat)
    cursor += moof.byteLength + mdat.byteLength
  })
  return { bytes: concat(...parts), initLength, fragments: out }
}

/** A 1920x800 H.264 video fMP4 with two fragments of 6 and 4 seconds. */
export function h264Fmp4(): SyntheticFmp4 {
  return buildFmp4(moov('vide', visualEntry('avc1', 1920, 800, avcC())), [
    { durations: [6000], sizes: [300] },
    { durations: [2000, 2000], sizes: [400, 100] },
  ])
}
