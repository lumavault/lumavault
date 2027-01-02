// Reads an fMP4 sample entry (the stsd child box) into the RFC 6381 codec string, picture size
// and dynamic range an HLS master playlist names. Shared by the fMP4 layout parser.

import type { VideoRangeValue } from '#/data/cinema/object-layout/types.js'

export interface SampleEntryInfo {
  codec: string | null
  width: number | null
  height: number | null
  videoRange: VideoRangeValue | null
  // E-AC-3 whose header marks Dolby Atmos (joint object coding).
  atmos: boolean
}

export interface ChildBox {
  type: string
  // The whole box, header included.
  box: Uint8Array
  // Everything after the box header.
  body: Uint8Array
}

// Box header, reserved bytes and data reference index before a sample entry's own fields.
const SAMPLE_ENTRY_HEADER_BYTES = 16
const VISUAL_ENTRY_FIELDS_BYTES = 70
const VISUAL_WIDTH_OFFSET = 32
const AUDIO_ENTRY_FIELDS_BYTES: Record<number, number> = { 0: 20, 1: 36, 2: 56 }

const VIDEO_ENTRIES = new Set([
  'avc1',
  'avc3',
  'hvc1',
  'hev1',
  'dvh1',
  'dvhe',
  'av01',
])
const AUDIO_ENTRIES = new Set(['mp4a', 'ec-3', 'ac-3', 'Opus', 'fLaC'])

// ISO/IEC 23001-8 transfer characteristics that mark HDR.
const TRANSFER_PQ = 16
const TRANSFER_HLG = 18

// Field widths in bits of a dec3 box (ETSI TS 102 366 annex F), up to the Atmos flag.
const DEC3_DATA_RATE_BITS = 13
const DEC3_NUM_IND_SUB_BITS = 3
// fscod through the reserved bits before num_dep_sub, per independent substream.
const DEC3_SUBSTREAM_FIELDS_BITS = 19
const DEC3_NUM_DEP_SUB_BITS = 4
const DEC3_CHAN_LOC_BITS = 9
const DEC3_NO_CHAN_LOC_BITS = 1
const DEC3_EXTENSION_RESERVED_BITS = 7

// MPEG-4 object type indications in esds.
const OTI_MPEG4_AUDIO = 0x40
const OTI_MP3 = new Set([0x69, 0x6b])
const AAC_LC_OBJECT_TYPE = 2
// Apple's HLS spec names MP3 with this audio object type.
const MP3_AUDIO_OBJECT_TYPE = 34

/** Reads the fourcc at offset. */
export function readType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4))
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Lists the boxes laid end to end in bytes, stopping at the first malformed one. */
export function childBoxes(bytes: Uint8Array, start = 0): ChildBox[] {
  const out: ChildBox[] = []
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
    if (size < headerSize || offset + size > bytes.byteLength) break
    out.push({
      type: readType(bytes, offset + 4),
      box: bytes.subarray(offset, offset + size),
      body: bytes.subarray(offset + headerSize, offset + size),
    })
    offset += size
  }
  return out
}

function hex2(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0')
}

function dec2(value: number): string {
  return String(value).padStart(2, '0')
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
// the constraint bytes with trailing zero bytes left out.
function hevcCodec(entry: string, hvcC: Uint8Array): string | null {
  if (hvcC.byteLength < 13) return null
  const dv = view(hvcC)
  const space = ['', 'A', 'B', 'C'][hvcC[1]! >> 6]!
  const tier = hvcC[1]! & 0x20 ? 'H' : 'L'
  const profile = hvcC[1]! & 0x1f
  const compat = reverseBits32(dv.getUint32(2, false))
    .toString(16)
    .toUpperCase()
  const constraints = Array.from(hvcC.subarray(6, 12))
  while (constraints.length > 0 && constraints[constraints.length - 1] === 0) {
    constraints.pop()
  }
  const tail = constraints.map((b) => `.${hex2(b)}`).join('')
  return `${entry}.${space}${profile}.${compat}.${tier}${hvcC[12]!}${tail}`
}

function dolbyVisionCodec(entry: string, config: Uint8Array): string | null {
  if (config.byteLength < 4) return null
  const profile = config[2]! >> 1
  const level = ((config[2]! & 1) << 5) | (config[3]! >> 3)
  return `${entry}.${dec2(profile)}.${dec2(level)}`
}

function av1Codec(av1C: Uint8Array): string | null {
  if (av1C.byteLength < 3) return null
  const profile = av1C[1]! >> 5
  const level = av1C[1]! & 0x1f
  const tier = av1C[2]! & 0x80 ? 'H' : 'M'
  const highBitDepth = (av1C[2]! & 0x40) !== 0
  const twelveBit = (av1C[2]! & 0x20) !== 0
  const depth = highBitDepth ? (twelveBit ? 12 : 10) : 8
  return `av01.${profile}.${dec2(level)}${tier}.${dec2(depth)}`
}

// Reads an MPEG-4 descriptor's tag, its size and where its payload starts.
function readDescriptor(
  bytes: Uint8Array,
  offset: number,
): { tag: number; size: number; start: number } | null {
  if (offset >= bytes.byteLength) return null
  const tag = bytes[offset]!
  let size = 0
  let cursor = offset + 1
  for (let i = 0; i < 4 && cursor < bytes.byteLength; i++) {
    const b = bytes[cursor++]!
    size = (size << 7) | (b & 0x7f)
    if ((b & 0x80) === 0) break
  }
  return { tag, size, start: cursor }
}

// An esds body's object type indication and the AudioSpecificConfig after it, when it has one.
function decoderConfig(
  esds: Uint8Array,
): { oti: number; specific: Uint8Array | null } | null {
  // FullBox version and flags come first.
  const es = readDescriptor(esds, 4)
  if (!es || es.tag !== 0x03) return null
  const flags = esds[es.start + 2] ?? 0
  let cursor = es.start + 3
  if (flags & 0x80) cursor += 2
  if (flags & 0x40) cursor += 1 + (esds[cursor] ?? 0)
  if (flags & 0x20) cursor += 2
  const config = readDescriptor(esds, cursor)
  if (!config || config.tag !== 0x04) return null
  const specific = readDescriptor(esds, config.start + 13)
  return {
    oti: esds[config.start] ?? 0,
    specific: specific?.tag === 0x05 ? esds.subarray(specific.start) : null,
  }
}

function mp4aCodec(esds: Uint8Array): string | null {
  const config = decoderConfig(esds)
  if (!config) return null
  const { oti, specific } = config
  if (OTI_MP3.has(oti)) return `mp4a.40.${MP3_AUDIO_OBJECT_TYPE}`
  if (oti !== OTI_MPEG4_AUDIO) return `mp4a.${hex2(oti)}`
  if (!specific) return 'mp4a.40.2'
  const first = specific[0] ?? 0
  let objectType = first >> 3
  if (objectType === 31) {
    const second = specific[1] ?? 0
    objectType = 32 + (((first & 0x07) << 3) | (second >> 5))
  }
  return `mp4a.40.${objectType}`
}

/**
 * Whether a whole mp4a sample entry box holds two-channel AAC-LC. Read from the decoder config,
 * since the entry's own channel count can say 2 for any layout.
 */
export function isStereoAacEntry(entry: Uint8Array): boolean {
  const esds = audioEntryBoxes(entry).find((box) => box.type === 'esds')
  const config = esds ? decoderConfig(esds.body) : null
  if (config?.oti !== OTI_MPEG4_AUDIO || !config.specific) return false
  const [first = 0, second = 0] = config.specific
  // 5 bits of object type, 4 of sample rate index, 4 of channel configuration.
  return first >> 3 === AAC_LC_OBJECT_TYPE && ((second >> 3) & 0x0f) === 2
}

function colourRange(boxes: ChildBox[]): VideoRangeValue | null {
  const colr = boxes.find((box) => box.type === 'colr')
  if (!colr || colr.body.byteLength < 10) return null
  const kind = readType(colr.body, 0)
  if (kind !== 'nclx' && kind !== 'nclc') return null
  const transfer = view(colr.body).getUint16(6, false)
  if (transfer === TRANSFER_PQ) return 'pq'
  if (transfer === TRANSFER_HLG) return 'hlg'
  return 'sdr'
}

function describeVideo(type: string, entry: Uint8Array): SampleEntryInfo {
  const dv = view(entry)
  const width =
    entry.byteLength >= VISUAL_WIDTH_OFFSET + 4
      ? dv.getUint16(VISUAL_WIDTH_OFFSET, false)
      : 0
  const height =
    entry.byteLength >= VISUAL_WIDTH_OFFSET + 4
      ? dv.getUint16(VISUAL_WIDTH_OFFSET + 2, false)
      : 0
  const boxes = childBoxes(
    entry,
    SAMPLE_ENTRY_HEADER_BYTES + VISUAL_ENTRY_FIELDS_BYTES,
  )
  const body = (name: string) => boxes.find((box) => box.type === name)?.body
  let codec: string | null = null
  let videoRange = colourRange(boxes)
  if (type === 'avc1' || type === 'avc3') {
    const avcC = body('avcC')
    codec = avcC ? avcCodec(type, avcC) : null
  } else if (type === 'hvc1' || type === 'hev1') {
    // A Dolby Vision 8 track keeps its HEVC sample entry, so it is named by that base alone.
    const hvcC = body('hvcC')
    codec = hvcC ? hevcCodec(type, hvcC) : null
  } else if (type === 'dvh1' || type === 'dvhe') {
    const config = body('dvcC') ?? body('dvvC')
    codec = config ? dolbyVisionCodec(type, config) : null
    videoRange = videoRange ?? 'pq'
  } else if (type === 'av01') {
    const av1C = body('av1C')
    codec = av1C ? av1Codec(av1C) : null
  }
  return {
    codec,
    width: width > 0 ? width : null,
    height: height > 0 ? height : null,
    videoRange: videoRange ?? 'sdr',
    atmos: false,
  }
}

// Reads whether a dec3 body (ETSI TS 102 366 annex F) marks Atmos: after the independent
// substreams, flag_ec3_extension_type_a is set for joint object coding. Each substream ends with
// a channel location when it has dependent substreams, or one reserved bit if not.
function eac3Atmos(dec3: Uint8Array): boolean {
  let bit = 0
  const read = (n: number): number => {
    let value = 0
    for (let i = 0; i < n; i++, bit++) {
      const byte = dec3[bit >> 3]
      if (byte === undefined) return -1
      value = (value << 1) | ((byte >> (7 - (bit & 7))) & 1)
    }
    return value
  }
  read(DEC3_DATA_RATE_BITS)
  const independent = read(DEC3_NUM_IND_SUB_BITS) + 1
  for (let i = 0; i < independent; i++) {
    read(DEC3_SUBSTREAM_FIELDS_BITS)
    const dependent = read(DEC3_NUM_DEP_SUB_BITS)
    read(dependent > 0 ? DEC3_CHAN_LOC_BITS : DEC3_NO_CHAN_LOC_BITS)
  }
  read(DEC3_EXTENSION_RESERVED_BITS)
  return read(1) === 1
}

// The config boxes after an audio sample entry's own fields, whose size depends on its version.
function audioEntryBoxes(entry: Uint8Array): ChildBox[] {
  const version = entry.byteLength >= 18 ? view(entry).getUint16(16, false) : 0
  const fields =
    AUDIO_ENTRY_FIELDS_BYTES[version] ?? AUDIO_ENTRY_FIELDS_BYTES[0]!
  return childBoxes(entry, SAMPLE_ENTRY_HEADER_BYTES + fields)
}

function describeAudio(type: string, entry: Uint8Array): SampleEntryInfo {
  const children = audioEntryBoxes(entry)
  let codec: string | null = type
  let atmos = false
  if (type === 'mp4a') {
    const esds = children.find((box) => box.type === 'esds')
    codec = esds ? mp4aCodec(esds.body) : null
  }
  if (type === 'ec-3') {
    const dec3 = children.find((box) => box.type === 'dec3')
    atmos = dec3 ? eac3Atmos(dec3.body) : false
  }
  return { codec, width: null, height: null, videoRange: null, atmos }
}

/** Describes a whole sample entry box (header included) of the given fourcc. */
export function describeSampleEntry(
  type: string,
  entry: Uint8Array,
): SampleEntryInfo {
  if (VIDEO_ENTRIES.has(type)) return describeVideo(type, entry)
  if (AUDIO_ENTRIES.has(type)) return describeAudio(type, entry)
  return {
    codec: null,
    width: null,
    height: null,
    videoRange: null,
    atmos: false,
  }
}
