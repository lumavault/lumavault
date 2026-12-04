// Parses ISO BMFF (fMP4) top-level boxes to locate the initialization segment (ftyp + moov)
// and per-fragment (moof + mdat) byte ranges and durations for HLS byte-range playlists.
import {
  HLS_BOX_HEADER_PROBE_BYTES,
  HLS_FALLBACK_SEGMENT_DURATION_SEC,
  HLS_INLINE_PARSE_MAX_BYTES,
  HLS_MAX_MOOF_BYTES,
  HLS_MAX_MOOV_BYTES,
} from './constants.js'

export interface Fmp4Segment {
  offset: number
  length: number
  durationSeconds: number
}

export interface Fmp4Layout {
  initRange: { offset: number; length: number } | null
  segments: Fmp4Segment[]
}

export type ReadObjectRange = (
  objectId: string,
  start: number,
  length: number,
) => Promise<Uint8Array>

interface BoxHeader {
  type: string
  headerSize: number
  boxSize: number
}

function readAsciiType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  )
}

function parseBoxHeader(
  bytes: Uint8Array,
  offset: number,
  endLimit: number,
): BoxHeader | null {
  if (offset + 8 > endLimit) {
    return null
  }
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset + offset,
    endLimit - offset,
  )
  const rawSize = view.getUint32(0, false)
  const type = readAsciiType(bytes, offset + 4)

  if (rawSize === 0) {
    return { type, headerSize: 8, boxSize: endLimit - offset }
  }
  if (rawSize === 1) {
    if (offset + 16 > endLimit) {
      return null
    }
    const largeSize = Number(view.getBigUint64(8, false))
    if (!Number.isSafeInteger(largeSize) || largeSize < 16) {
      return null
    }
    return { type, headerSize: 16, boxSize: largeSize }
  }
  if (rawSize < 8) {
    return null
  }
  return { type, headerSize: 8, boxSize: rawSize }
}

function parseFullBoxTimescale(boxBytes: Uint8Array): number {
  if (boxBytes.byteLength < 12) {
    return 0
  }
  const version = boxBytes[8]!
  const offset = version === 1 ? 28 : 20
  if (offset + 4 > boxBytes.byteLength) {
    return 0
  }
  const view = new DataView(boxBytes.buffer, boxBytes.byteOffset + offset, 4)
  return view.getUint32(0, false)
}

function walkChildBoxes(
  bytes: Uint8Array,
  start: number,
  end: number,
  visitor: (type: string, boxSlice: Uint8Array) => void,
): void {
  let offset = start
  while (offset + 8 <= end) {
    const header = parseBoxHeader(bytes, offset, end)
    if (!header || offset + header.boxSize > end) {
      break
    }
    visitor(header.type, bytes.subarray(offset, offset + header.boxSize))
    offset += header.boxSize
  }
}

function extractMoovTimescale(moovBytes: Uint8Array): number {
  const header = parseBoxHeader(moovBytes, 0, moovBytes.byteLength)
  if (!header) {
    return 0
  }
  let movieTimescale = 0
  let trackTimescale = 0

  walkChildBoxes(
    moovBytes,
    header.headerSize,
    moovBytes.byteLength,
    (type, child) => {
      if (type === 'mvhd' && movieTimescale === 0) {
        movieTimescale = parseFullBoxTimescale(child)
      } else if (type === 'trak' && trackTimescale === 0) {
        const trakHeader = parseBoxHeader(child, 0, child.byteLength)
        if (!trakHeader) {
          return
        }
        walkChildBoxes(
          child,
          trakHeader.headerSize,
          child.byteLength,
          (tType, tChild) => {
            if (tType !== 'mdia') {
              return
            }
            const mdiaHeader = parseBoxHeader(tChild, 0, tChild.byteLength)
            if (!mdiaHeader) {
              return
            }
            walkChildBoxes(
              tChild,
              mdiaHeader.headerSize,
              tChild.byteLength,
              (mType, mChild) => {
                if (mType === 'mdhd' && trackTimescale === 0) {
                  trackTimescale = parseFullBoxTimescale(mChild)
                }
              },
            )
          },
        )
      }
    },
  )

  return trackTimescale > 0 ? trackTimescale : movieTimescale
}

function extractTfhdDefaultDuration(tfhdBytes: Uint8Array): number {
  if (tfhdBytes.byteLength < 16) {
    return 0
  }
  const view = new DataView(
    tfhdBytes.buffer,
    tfhdBytes.byteOffset,
    tfhdBytes.byteLength,
  )
  const flags = view.getUint32(8, false) & 0x00ffffff
  let cursor = 16
  if (flags & 0x000001) cursor += 8
  if (flags & 0x000002) cursor += 4
  if (flags & 0x000008) {
    if (cursor + 4 > tfhdBytes.byteLength) {
      return 0
    }
    return view.getUint32(cursor, false)
  }
  return 0
}

function extractTrunDurationTicks(
  trunBytes: Uint8Array,
  defaultSampleDuration: number,
): number {
  if (trunBytes.byteLength < 16) {
    return 0
  }
  const view = new DataView(
    trunBytes.buffer,
    trunBytes.byteOffset,
    trunBytes.byteLength,
  )
  const flags = view.getUint32(8, false) & 0x00ffffff
  const sampleCount = view.getUint32(12, false)
  let cursor = 16
  if (flags & 0x000001) cursor += 4
  if (flags & 0x000004) cursor += 4

  const hasDuration = (flags & 0x000100) !== 0
  if (!hasDuration) {
    return sampleCount * defaultSampleDuration
  }

  const perSampleBytes =
    4 +
    ((flags & 0x000200) !== 0 ? 4 : 0) +
    ((flags & 0x000400) !== 0 ? 4 : 0) +
    ((flags & 0x000800) !== 0 ? 4 : 0)

  let total = 0
  for (let i = 0; i < sampleCount; i++) {
    if (cursor + 4 > trunBytes.byteLength) {
      break
    }
    total += view.getUint32(cursor, false)
    cursor += perSampleBytes
  }
  return total
}

function extractMoofDurationTicks(moofBytes: Uint8Array): number {
  const header = parseBoxHeader(moofBytes, 0, moofBytes.byteLength)
  if (!header) {
    return 0
  }
  let ticks = 0
  walkChildBoxes(
    moofBytes,
    header.headerSize,
    moofBytes.byteLength,
    (type, traf) => {
      if (type !== 'traf' || ticks > 0) {
        return
      }
      const trafHeader = parseBoxHeader(traf, 0, traf.byteLength)
      if (!trafHeader) {
        return
      }
      let defaultDuration = 0
      const truns: Uint8Array[] = []
      walkChildBoxes(
        traf,
        trafHeader.headerSize,
        traf.byteLength,
        (cType, child) => {
          if (cType === 'tfhd') {
            defaultDuration = extractTfhdDefaultDuration(child)
          } else if (cType === 'trun') {
            truns.push(child)
          }
        },
      )
      for (const trun of truns) {
        ticks += extractTrunDurationTicks(trun, defaultDuration)
      }
    },
  )
  return ticks
}

/**
 * Parses an fMP4 layout from an in-memory buffer containing the entire object.
 */
export function parseFmp4Buffer(bytes: Uint8Array): Fmp4Layout {
  const sizeBytes = bytes.byteLength
  let offset = 0
  let initEnd: number | null = null
  let timescale = 0
  let pendingMoof: { offset: number; ticks: number } | null = null
  const segments: Fmp4Segment[] = []

  while (offset + 8 <= sizeBytes) {
    const header = parseBoxHeader(bytes, offset, sizeBytes)
    if (!header || offset + header.boxSize > sizeBytes) {
      break
    }
    const boxSlice = bytes.subarray(offset, offset + header.boxSize)
    if (header.type === 'moov' && initEnd === null) {
      initEnd = offset + header.boxSize
      timescale = extractMoovTimescale(boxSlice)
    } else if (header.type === 'moof') {
      pendingMoof = { offset, ticks: extractMoofDurationTicks(boxSlice) }
    } else if (header.type === 'mdat' && pendingMoof) {
      const segLength = offset + header.boxSize - pendingMoof.offset
      const durationSeconds =
        pendingMoof.ticks > 0 && timescale > 0
          ? pendingMoof.ticks / timescale
          : HLS_FALLBACK_SEGMENT_DURATION_SEC
      segments.push({
        offset: pendingMoof.offset,
        length: segLength,
        durationSeconds,
      })
      pendingMoof = null
    }
    offset += header.boxSize
  }

  return {
    initRange: initEnd !== null ? { offset: 0, length: initEnd } : null,
    segments,
  }
}

/**
 * Parses an fMP4 layout from Storage Gateway using bounded Range requests so large
 * mdat payloads are never downloaded.
 */
export async function parseFmp4Layout(
  objectId: string,
  sizeBytes: number,
  readRange: ReadObjectRange,
): Promise<Fmp4Layout> {
  if (sizeBytes <= 0) {
    return { initRange: null, segments: [] }
  }
  if (sizeBytes <= HLS_INLINE_PARSE_MAX_BYTES) {
    const all = await readRange(objectId, 0, sizeBytes)
    return parseFmp4Buffer(all)
  }

  let offset = 0
  let initEnd: number | null = null
  let timescale = 0
  let pendingMoof: { offset: number; ticks: number } | null = null
  const segments: Fmp4Segment[] = []

  while (offset + 8 <= sizeBytes) {
    const probeLen = Math.min(HLS_BOX_HEADER_PROBE_BYTES, sizeBytes - offset)
    const probe = await readRange(objectId, offset, probeLen)
    const header = parseBoxHeader(
      probe,
      0,
      offset + probe.byteLength > sizeBytes
        ? sizeBytes - offset
        : probe.byteLength,
    )
    if (!header || offset + header.boxSize > sizeBytes) {
      break
    }
    // Adjust rawSize === 0 boxSize to actual remaining bytes in the object.
    const boxSize =
      probe.byteLength >= 4 &&
      new DataView(probe.buffer, probe.byteOffset, 4).getUint32(0, false) === 0
        ? sizeBytes - offset
        : header.boxSize

    if (header.type === 'moov' && initEnd === null) {
      initEnd = offset + boxSize
      if (boxSize <= HLS_MAX_MOOV_BYTES) {
        const moovBytes = await readRange(objectId, offset, boxSize)
        timescale = extractMoovTimescale(moovBytes)
      }
    } else if (header.type === 'moof') {
      const ticks =
        boxSize <= HLS_MAX_MOOF_BYTES
          ? extractMoofDurationTicks(await readRange(objectId, offset, boxSize))
          : 0
      pendingMoof = { offset, ticks }
    } else if (header.type === 'mdat' && pendingMoof) {
      const segLength = offset + boxSize - pendingMoof.offset
      const durationSeconds =
        pendingMoof.ticks > 0 && timescale > 0
          ? pendingMoof.ticks / timescale
          : HLS_FALLBACK_SEGMENT_DURATION_SEC
      segments.push({
        offset: pendingMoof.offset,
        length: segLength,
        durationSeconds,
      })
      pendingMoof = null
    }
    offset += boxSize
  }

  return {
    initRange: initEnd !== null ? { offset: 0, length: initEnd } : null,
    segments,
  }
}
