// Parses ISO BMFF (fMP4) top-level boxes into the layout HLS byte-range playlists need: the
// init segment length, the codec, size and range from its header, and each fragment's byte
// range, duration and I-frame length (moof, mdat header and first sample).
import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'

import {
  HLS_BOX_HEADER_PROBE_BYTES,
  HLS_FALLBACK_SEGMENT_DURATION_SEC,
  HLS_INLINE_PARSE_MAX_BYTES,
  HLS_MAX_MOOF_BYTES,
  HLS_MAX_MOOV_BYTES,
} from './constants.js'
import {
  childBoxes,
  describeSampleEntry,
  isStereoAacEntry,
  readType,
  type ChildBox,
  type SampleEntryInfo,
} from './hls-codecs.js'

export type ReadObjectRange = (
  objectId: string,
  start: number,
  length: number,
) => Promise<Uint8Array>

interface MoofInfo {
  ticks: number
  samples: number
  firstSampleSize: number
  // Absolute object offset where the first sample starts, when the moof says.
  dataStart: number | null
}

const TFHD_BASE_DATA_OFFSET = 0x000001
const TFHD_SAMPLE_DESCRIPTION_INDEX = 0x000002
const TFHD_DEFAULT_DURATION = 0x000008
const TFHD_DEFAULT_SIZE = 0x000010
const TRUN_DATA_OFFSET = 0x000001
const TRUN_FIRST_SAMPLE_FLAGS = 0x000004
const TRUN_SAMPLE_DURATION = 0x000100
const TRUN_SAMPLE_SIZE = 0x000200
const TRUN_SAMPLE_FLAGS = 0x000400
const TRUN_SAMPLE_CTO = 0x000800

const EMPTY_HEADER: SampleEntryInfo = {
  codec: null,
  width: null,
  height: null,
  videoRange: null,
  atmos: false,
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function child(boxes: ChildBox[], type: string): ChildBox | undefined {
  return boxes.find((box) => box.type === type)
}

// Timescale of an mvhd or mdhd body: version 1 widens the two times before it.
function fullBoxTimescale(body: Uint8Array): number {
  const offset = body[0] === 1 ? 20 : 12
  return body.byteLength >= offset + 4 ? view(body).getUint32(offset, false) : 0
}

// The first sample entry of a track, from its mdia's child boxes.
function firstSampleEntry(mdiaBoxes: ChildBox[]): ChildBox | undefined {
  const minf = child(mdiaBoxes, 'minf')
  const stbl = minf ? child(childBoxes(minf.body), 'stbl') : undefined
  const stsd = stbl ? child(childBoxes(stbl.body), 'stsd') : undefined
  // stsd is a FullBox with an entry count before its entries.
  return stsd ? childBoxes(stsd.body, 8)[0] : undefined
}

/**
 * Whether an fMP4 holds one track and it is two-channel AAC-LC, from its leading bytes, which
 * must reach past the whole moov.
 */
export function isStereoAacFmp4(head: Uint8Array): boolean {
  const moov = child(childBoxes(head), 'moov')
  const traks = moov
    ? childBoxes(moov.body).filter((box) => box.type === 'trak')
    : []
  const mdia = traks[0] ? child(childBoxes(traks[0].body), 'mdia') : undefined
  const entry = mdia ? firstSampleEntry(childBoxes(mdia.body)) : undefined
  return (
    traks.length === 1 && entry?.type === 'mp4a' && isStereoAacEntry(entry.box)
  )
}

// Reads the first video track of a moov, else its first audio track.
function parseMoov(
  moovBody: Uint8Array,
): SampleEntryInfo & { timescale: number } {
  const boxes = childBoxes(moovBody)
  const mvhd = child(boxes, 'mvhd')
  const movieTimescale = mvhd ? fullBoxTimescale(mvhd.body) : 0
  const tracks = boxes
    .filter((box) => box.type === 'trak')
    .map((trak) => {
      const mdia = child(childBoxes(trak.body), 'mdia')
      const mdiaBoxes = mdia ? childBoxes(mdia.body) : []
      const hdlr = child(mdiaBoxes, 'hdlr')
      const mdhd = child(mdiaBoxes, 'mdhd')
      const entry = firstSampleEntry(mdiaBoxes)
      return {
        handler:
          hdlr && hdlr.body.byteLength >= 12 ? readType(hdlr.body, 8) : '',
        timescale: mdhd ? fullBoxTimescale(mdhd.body) : 0,
        header: entry
          ? describeSampleEntry(entry.type, entry.box)
          : EMPTY_HEADER,
      }
    })
  const track =
    tracks.find((t) => t.handler === 'vide') ??
    tracks.find((t) => t.handler === 'soun') ??
    tracks[0]
  return {
    ...(track?.header ?? EMPTY_HEADER),
    timescale: track && track.timescale > 0 ? track.timescale : movieTimescale,
  }
}

function parseTfhd(body: Uint8Array) {
  const dv = view(body)
  const flags = body.byteLength >= 4 ? dv.getUint32(0, false) & 0xffffff : 0
  let cursor = 8
  const read32 = () => {
    const value =
      cursor + 4 <= body.byteLength ? dv.getUint32(cursor, false) : 0
    cursor += 4
    return value
  }
  let baseDataOffset: number | null = null
  if (flags & TFHD_BASE_DATA_OFFSET) {
    baseDataOffset =
      cursor + 8 <= body.byteLength
        ? Number(dv.getBigUint64(cursor, false))
        : null
    cursor += 8
  }
  if (flags & TFHD_SAMPLE_DESCRIPTION_INDEX) cursor += 4
  const defaultDuration = flags & TFHD_DEFAULT_DURATION ? read32() : 0
  const defaultSize = flags & TFHD_DEFAULT_SIZE ? read32() : 0
  return { baseDataOffset, defaultDuration, defaultSize }
}

function parseTrun(
  body: Uint8Array,
  defaultDuration: number,
  defaultSize: number,
) {
  if (body.byteLength < 8) {
    return {
      ticks: 0,
      samples: 0,
      firstSampleSize: defaultSize,
      dataOffset: null,
    }
  }
  const dv = view(body)
  const flags = dv.getUint32(0, false) & 0xffffff
  const sampleCount = dv.getUint32(4, false)
  let cursor = 8
  let dataOffset: number | null = null
  if (flags & TRUN_DATA_OFFSET) {
    dataOffset =
      cursor + 4 <= body.byteLength ? dv.getInt32(cursor, false) : null
    cursor += 4
  }
  if (flags & TRUN_FIRST_SAMPLE_FLAGS) cursor += 4
  const hasDuration = (flags & TRUN_SAMPLE_DURATION) !== 0
  const hasSize = (flags & TRUN_SAMPLE_SIZE) !== 0
  const perSample =
    (hasDuration ? 4 : 0) +
    (hasSize ? 4 : 0) +
    (flags & TRUN_SAMPLE_FLAGS ? 4 : 0) +
    (flags & TRUN_SAMPLE_CTO ? 4 : 0)
  const sizeAt = cursor + (hasDuration ? 4 : 0)
  const firstSampleSize =
    hasSize && sampleCount > 0 && sizeAt + 4 <= body.byteLength
      ? dv.getUint32(sizeAt, false)
      : defaultSize
  if (!hasDuration) {
    return {
      ticks: sampleCount * defaultDuration,
      samples: sampleCount,
      firstSampleSize,
      dataOffset,
    }
  }
  let ticks = 0
  for (let i = 0; i < sampleCount && cursor + 4 <= body.byteLength; i++) {
    ticks += dv.getUint32(cursor, false)
    cursor += perSample
  }
  return { ticks, samples: sampleCount, firstSampleSize, dataOffset }
}

// Reads the first track fragment, the only one in Cinema's single-track objects.
function parseMoof(moofBody: Uint8Array, moofOffset: number): MoofInfo {
  const traf = child(childBoxes(moofBody), 'traf')
  if (!traf) {
    return { ticks: 0, samples: 0, firstSampleSize: 0, dataStart: null }
  }
  const boxes = childBoxes(traf.body)
  const tfhdBox = child(boxes, 'tfhd')
  const tfhd = tfhdBox
    ? parseTfhd(tfhdBox.body)
    : { baseDataOffset: null, defaultDuration: 0, defaultSize: 0 }
  let ticks = 0
  let samples = 0
  let first: ReturnType<typeof parseTrun> | null = null
  for (const box of boxes) {
    if (box.type !== 'trun') continue
    const trun = parseTrun(box.body, tfhd.defaultDuration, tfhd.defaultSize)
    first ??= trun
    ticks += trun.ticks
    samples += trun.samples
  }
  const base = tfhd.baseDataOffset ?? moofOffset
  const dataStart =
    first?.dataOffset != null ? base + first.dataOffset : tfhd.baseDataOffset
  return {
    ticks,
    samples,
    firstSampleSize: first?.firstSampleSize ?? 0,
    dataStart,
  }
}

/**
 * Parses an fMP4 object's layout through bounded range reads, so large mdat payloads are
 * never downloaded. Objects under the inline limit are read in one request.
 */
export async function parseFmp4Layout(
  objectId: string,
  sizeBytes: number,
  readRange: ReadObjectRange,
): Promise<ObjectLayout> {
  const layout: ObjectLayout = {
    ...EMPTY_HEADER,
    sizeBytes,
    initLength: null,
    frameRate: null,
    fragments: [],
  }
  if (sizeBytes <= 0) {
    return layout
  }
  let read = (start: number, length: number) =>
    readRange(objectId, start, length)
  if (sizeBytes <= HLS_INLINE_PARSE_MAX_BYTES) {
    const all = await readRange(objectId, 0, sizeBytes)
    read = async (start, length) => all.subarray(start, start + length)
  }

  let offset = 0
  let timescale = 0
  let totalTicks = 0
  let totalSamples = 0
  let pendingMoof: (MoofInfo & { offset: number }) | null = null
  while (offset + 8 <= sizeBytes) {
    const probe = await read(
      offset,
      Math.min(HLS_BOX_HEADER_PROBE_BYTES, sizeBytes - offset),
    )
    if (probe.byteLength < 8) break
    const dv = view(probe)
    const raw = dv.getUint32(0, false)
    const type = readType(probe, 4)
    let headerSize = 8
    let boxSize = raw
    if (raw === 0) {
      boxSize = sizeBytes - offset
    } else if (raw === 1) {
      if (probe.byteLength < 16) break
      boxSize = Number(dv.getBigUint64(8, false))
      headerSize = 16
    }
    if (
      !Number.isSafeInteger(boxSize) ||
      boxSize < headerSize ||
      offset + boxSize > sizeBytes
    ) {
      break
    }

    if (type === 'moov' && layout.initLength === null) {
      layout.initLength = offset + boxSize
      if (boxSize <= HLS_MAX_MOOV_BYTES) {
        const moov = await read(offset, boxSize)
        const { timescale: ts, ...header } = parseMoov(
          moov.subarray(headerSize),
        )
        timescale = ts
        Object.assign(layout, header)
      }
    } else if (type === 'moof') {
      const info =
        boxSize <= HLS_MAX_MOOF_BYTES
          ? parseMoof(
              (await read(offset, boxSize)).subarray(headerSize),
              offset,
            )
          : { ticks: 0, samples: 0, firstSampleSize: 0, dataStart: null }
      if (info.ticks > 0) {
        totalTicks += info.ticks
        totalSamples += info.samples
      }
      pendingMoof = { ...info, offset }
    } else if (type === 'mdat' && pendingMoof) {
      const length = offset + boxSize - pendingMoof.offset
      const dataStart = pendingMoof.dataStart ?? offset + headerSize
      const iframeEnd = dataStart + pendingMoof.firstSampleSize
      layout.fragments.push({
        offset: pendingMoof.offset,
        length,
        durationSeconds:
          pendingMoof.ticks > 0 && timescale > 0
            ? pendingMoof.ticks / timescale
            : HLS_FALLBACK_SEGMENT_DURATION_SEC,
        iframeLength:
          pendingMoof.firstSampleSize > 0 && iframeEnd <= offset + boxSize
            ? iframeEnd - pendingMoof.offset
            : length,
      })
      pendingMoof = null
    }
    offset += boxSize
  }
  // Only video has a range, and a sample of it is a frame.
  if (layout.videoRange !== null && totalTicks > 0 && timescale > 0) {
    layout.frameRate = (totalSamples * timescale) / totalTicks
  }
  return layout
}
