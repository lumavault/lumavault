// A small reader for the fragmented MP4 pieces a seek preview decodes: the video decoder
// config from an init header, and the first sample (a keyframe) of one I-frame byte range.

export interface VideoConfig {
  // RFC 6381 codec string, as WebCodecs expects it.
  codec: string
  // The avcC, hvcC or av1C box body.
  description: Uint8Array
  codedWidth: number
  codedHeight: number
}

interface Box {
  type: string
  // Box start within the bytes searched.
  offset: number
  headerSize: number
  // Everything after the header, cut short when the bytes end first.
  body: Uint8Array
}

// Offsets within a visual sample entry's body: reserved bytes and the data reference index
// come first, then the visual fields, then the config boxes.
const VISUAL_WIDTH_OFFSET = 24
const VISUAL_CHILDREN_OFFSET = 78

const TFHD_BASE_DATA_OFFSET = 0x000001
const TFHD_SAMPLE_DESCRIPTION_INDEX = 0x000002
const TFHD_DEFAULT_DURATION = 0x000008
const TFHD_DEFAULT_SIZE = 0x000010
const TRUN_DATA_OFFSET = 0x000001
const TRUN_FIRST_SAMPLE_FLAGS = 0x000004
const TRUN_SAMPLE_DURATION = 0x000100
const TRUN_SAMPLE_SIZE = 0x000200

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function readType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4))
}

// Lists the boxes laid end to end in bytes. The last one may run past the end, as an I-frame
// range stops inside its mdat.
function boxes(bytes: Uint8Array, start = 0): Box[] {
  const out: Box[] = []
  const dv = view(bytes)
  let offset = start
  while (offset + 8 <= bytes.byteLength) {
    const raw = dv.getUint32(offset, false)
    let headerSize = 8
    let size = raw
    if (raw === 1) {
      if (offset + 16 > bytes.byteLength) break
      size = Number(dv.getBigUint64(offset + 8, false))
      headerSize = 16
    } else if (raw === 0) {
      size = bytes.byteLength - offset
    }
    if (size < headerSize) break
    out.push({
      type: readType(bytes, offset + 4),
      offset,
      headerSize,
      body: bytes.subarray(
        offset + headerSize,
        Math.min(offset + size, bytes.byteLength),
      ),
    })
    offset += size
  }
  return out
}

function find(list: Box[], type: string): Box | undefined {
  return list.find((box) => box.type === type)
}

function hex2(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0')
}

function avcCodec(entry: string, avcC: Uint8Array): string | null {
  if (avcC.byteLength < 4) return null
  return `${entry}.${hex2(avcC[1]!)}${hex2(avcC[2]!)}${hex2(avcC[3]!)}`
}

function reverseBits32(value: number): number {
  let out = 0
  for (let i = 0; i < 32; i++) {
    out = (out << 1) | ((value >>> i) & 1)
  }
  return out >>> 0
}

// ISO/IEC 14496-15 Annex E: profile space and idc, compatibility flags, tier and level, then
// the constraint bytes without trailing zeros.
function hevcCodec(entry: string, hvcC: Uint8Array): string | null {
  if (hvcC.byteLength < 13) return null
  const space = ['', 'A', 'B', 'C'][hvcC[1]! >> 6]!
  const tier = hvcC[1]! & 0x20 ? 'H' : 'L'
  const profile = hvcC[1]! & 0x1f
  const compat = reverseBits32(view(hvcC).getUint32(2, false))
    .toString(16)
    .toUpperCase()
  const constraints = Array.from(hvcC.subarray(6, 12))
  while (constraints.length > 0 && constraints[constraints.length - 1] === 0) {
    constraints.pop()
  }
  const tail = constraints.map((b) => `.${hex2(b)}`).join('')
  return `${entry}.${space}${profile}.${compat}.${tier}${hvcC[12]!}${tail}`
}

function av1Codec(av1C: Uint8Array): string | null {
  if (av1C.byteLength < 3) return null
  const profile = av1C[1]! >> 5
  const level = String(av1C[1]! & 0x1f).padStart(2, '0')
  const tier = av1C[2]! & 0x80 ? 'H' : 'M'
  const depth = av1C[2]! & 0x40 ? (av1C[2]! & 0x20 ? 12 : 10) : 8
  return `av01.${profile}.${level}${tier}.${String(depth).padStart(2, '0')}`
}

// Dolby Vision entries may carry an HEVC base layer, which is what a plain decoder can show.
const HEVC_BASE_ENTRY: Record<string, string> = {
  hvc1: 'hvc1',
  hev1: 'hev1',
  dvh1: 'hvc1',
  dvhe: 'hev1',
}
const DOLBY_VISION_ENTRIES = new Set(['dvh1', 'dvhe'])
const DOLBY_VISION_COMPATIBILITY_BYTE = 4

// Profile 5 has no compatible base layer (its compatibility id is 0), so decoding it as HEVC
// would draw the wrong colours.
function hasCompatibleBase(config: Uint8Array | undefined): boolean {
  return (
    config !== undefined &&
    config.byteLength > DOLBY_VISION_COMPATIBILITY_BYTE &&
    config[DOLBY_VISION_COMPATIBILITY_BYTE]! >> 4 !== 0
  )
}

function describeEntry(entry: Box): VideoConfig | null {
  const body = entry.body
  if (body.byteLength < VISUAL_CHILDREN_OFFSET) return null
  const dv = view(body)
  const codedWidth = dv.getUint16(VISUAL_WIDTH_OFFSET, false)
  const codedHeight = dv.getUint16(VISUAL_WIDTH_OFFSET + 2, false)
  const children = boxes(body, VISUAL_CHILDREN_OFFSET)
  const config = (type: string) => find(children, type)?.body
  let codec: string | null = null
  let description: Uint8Array | undefined
  if (entry.type === 'avc1' || entry.type === 'avc3') {
    description = config('avcC')
    codec = description ? avcCodec(entry.type, description) : null
  } else if (entry.type in HEVC_BASE_ENTRY) {
    if (
      DOLBY_VISION_ENTRIES.has(entry.type) &&
      !hasCompatibleBase(config('dvcC') ?? config('dvvC'))
    ) {
      return null
    }
    description = config('hvcC')
    codec = description
      ? hevcCodec(HEVC_BASE_ENTRY[entry.type]!, description)
      : null
  } else if (entry.type === 'av01') {
    description = config('av1C')
    codec = description ? av1Codec(description) : null
  }
  if (!codec || !description || codedWidth === 0 || codedHeight === 0) {
    return null
  }
  return { codec, description, codedWidth, codedHeight }
}

/** Reads the decoder config of the first video track in an init header, or null. */
export function readVideoConfig(init: Uint8Array): VideoConfig | null {
  const moov = find(boxes(init), 'moov')
  if (!moov) return null
  for (const trak of boxes(moov.body).filter((box) => box.type === 'trak')) {
    const mdia = find(boxes(trak.body), 'mdia')
    const mdiaBoxes = mdia ? boxes(mdia.body) : []
    const hdlr = find(mdiaBoxes, 'hdlr')
    if (!hdlr || hdlr.body.byteLength < 12 || readType(hdlr.body, 8) !== 'vide')
      continue
    const minf = find(mdiaBoxes, 'minf')
    const stbl = minf ? find(boxes(minf.body), 'stbl') : undefined
    const stsd = stbl ? find(boxes(stbl.body), 'stsd') : undefined
    // stsd is a FullBox with an entry count before its entries.
    const entry = stsd ? boxes(stsd.body, 8)[0] : undefined
    return entry ? describeEntry(entry) : null
  }
  return null
}

// Where the first sample starts, relative to the moof, and its size, from tfhd and trun.
function firstSample(
  moof: Box,
  rangeOffset: number,
): { start: number | null; size: number } {
  const traf = find(boxes(moof.body), 'traf')
  const trafBoxes = traf ? boxes(traf.body) : []
  const tfhd = find(trafBoxes, 'tfhd')?.body
  const trun = find(trafBoxes, 'trun')?.body
  let baseDataOffset: number | null = null
  let defaultSize = 0
  if (tfhd && tfhd.byteLength >= 8) {
    const dv = view(tfhd)
    const flags = dv.getUint32(0, false) & 0xffffff
    let cursor = 8
    if (flags & TFHD_BASE_DATA_OFFSET && cursor + 8 <= tfhd.byteLength) {
      // An absolute object offset, so it is made relative to this range.
      baseDataOffset =
        Number(dv.getBigUint64(cursor, false)) - rangeOffset - moof.offset
      cursor += 8
    }
    if (flags & TFHD_SAMPLE_DESCRIPTION_INDEX) cursor += 4
    if (flags & TFHD_DEFAULT_DURATION) cursor += 4
    if (flags & TFHD_DEFAULT_SIZE && cursor + 4 <= tfhd.byteLength) {
      defaultSize = dv.getUint32(cursor, false)
    }
  }
  if (!trun || trun.byteLength < 8) {
    return { start: baseDataOffset, size: defaultSize }
  }
  const dv = view(trun)
  const flags = dv.getUint32(0, false) & 0xffffff
  let cursor = 8
  let dataOffset: number | null = null
  if (flags & TRUN_DATA_OFFSET && cursor + 4 <= trun.byteLength) {
    dataOffset = dv.getInt32(cursor, false)
    cursor += 4
  }
  if (flags & TRUN_FIRST_SAMPLE_FLAGS) cursor += 4
  if (flags & TRUN_SAMPLE_DURATION) cursor += 4
  const size =
    flags & TRUN_SAMPLE_SIZE && cursor + 4 <= trun.byteLength
      ? dv.getUint32(cursor, false)
      : defaultSize
  const start =
    dataOffset !== null ? (baseDataOffset ?? 0) + dataOffset : baseDataOffset
  return { start, size }
}

/**
 * Reads the first sample of a fragment from its I-frame byte range: the moof, the mdat header
 * and at least the first sample. rangeOffset is where the range starts in its object.
 */
export function readFirstSample(
  range: Uint8Array,
  rangeOffset: number,
): Uint8Array | null {
  const list = boxes(range)
  const moofIndex = list.findIndex((box) => box.type === 'moof')
  const moof = list[moofIndex]
  const mdat = list[moofIndex + 1]
  if (!moof || mdat?.type !== 'mdat') return null
  const sample = firstSample(moof, rangeOffset)
  const start =
    sample.start !== null
      ? moof.offset + sample.start
      : mdat.offset + mdat.headerSize
  const end = sample.size > 0 ? start + sample.size : range.byteLength
  if (start < mdat.offset + mdat.headerSize || end > range.byteLength) {
    return null
  }
  return range.subarray(start, end)
}
