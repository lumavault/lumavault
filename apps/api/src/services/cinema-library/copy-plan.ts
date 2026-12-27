// The one rule for which quality copies a file gets. The downloader asks it with what it probed
// after conversion; the backfill sweep and the Portal read it over stored files.
import {
  listCopyPlanMediaFiles,
  listPendingCopies,
} from '#/data/cinema/media-file/get-copy-plan-media-file.js'
import type {
  CopyKindValue,
  CopyPlanMediaFile,
  MediaFileQuality,
} from '#/data/cinema/media-file/types.js'
import type { VideoRangeValue } from '#/data/cinema/object-layout/types.js'
import type { DbOrTx } from '#/db/index.js'
import { dolbyVisionProfile, videoCodecName } from '#/routers/cinema/convert.js'

import {
  COPY_BUFFER_SECONDS,
  COPY_KIND_SPECS,
  DOLBY_VISION_NO_COPIES,
  HEVC_4K_COPY_MIN_SOURCE_BITRATE,
  HEVC_COPIES_ENABLED,
  TIER_MIN_SIZE,
  TIERS,
} from './constants.js'

/** A quality tier, highest first. */
export type QualityTier = '4k' | '1080p' | '720p' | '480p'

export type VideoCodecValue = MediaFileQuality['videoCodec']

/** How a copy maps the source's dynamic range. */
export type ToneMapValue = 'none' | 'pq_to_sdr' | 'hlg_to_sdr'

/** A video stream as probed: display size in square pixels and bits per second on average. */
export interface ProbedVideo {
  width: number
  height: number
  codec: VideoCodecValue
  range: VideoRangeValue
  dolbyVisionProfile: number | null
  bitrate: number
}

/** One copy to make, with its exact even output size and rates in bits per second. */
export interface PlannedCopy {
  kind: CopyKindValue
  codec: 'h264' | 'hevc'
  width: number
  height: number
  averageBitrate: number
  maxBitrate: number
  bufferBits: number
  toneMap: ToneMapValue
}

export interface CopyRuleOptions {
  hevcCopies: boolean
}

/** A media file and the copies it still wants, in the order to make them. */
export interface MediaFileWantingCopies {
  mediaFileId: string
  copies: PlannedCopy[]
}

/** The quality tier a picture size reaches, by width or height, whichever gets there first. */
export function qualityTier(width: number, height: number): QualityTier {
  const reached = TIER_MIN_SIZE.find(
    (min) => width >= min.width || height >= min.height,
  )
  return reached?.tier ?? '480p'
}

/** Every copy the video gets, in the order to make them. */
export function planCopies(
  video: ProbedVideo,
  options: CopyRuleOptions = { hevcCopies: HEVC_COPIES_ENABLED },
): PlannedCopy[] {
  if (video.dolbyVisionProfile === DOLBY_VISION_NO_COPIES) {
    return []
  }
  const tier = qualityTier(video.width, video.height)
  const rank = TIERS.indexOf(tier)
  const wants4kHevc = video.bitrate > HEVC_4K_COPY_MIN_SOURCE_BITRATE
  // Smaller tiers always; the own tier too for a non-H.264 original, as its browser fallback.
  const wanted = COPY_KIND_SPECS.filter((spec) =>
    spec.codec === 'h264'
      ? TIERS.indexOf(spec.tier) > rank ||
        (spec.tier === tier && video.codec !== 'h264')
      : options.hevcCopies &&
        tier === '4k' &&
        // Players can't switch between AV1 and HEVC mid-film.
        video.codec === 'hevc' &&
        // With a 4K HEVC copy, Auto stays on HEVC, so it needs the smaller ones for slow links.
        (wants4kHevc || (spec.tier !== '4k' && video.range !== 'sdr')),
  )
  return wanted.map((spec) => {
    const scale = Math.min(
      spec.boxWidth / video.width,
      spec.boxHeight / video.height,
      1,
    )
    return {
      kind: spec.kind,
      codec: spec.codec,
      width: evenSize(video.width * scale),
      height: evenSize(video.height * scale),
      averageBitrate: spec.averageBitrate,
      maxBitrate: spec.maxBitrate,
      bufferBits: spec.maxBitrate * COPY_BUFFER_SECONDS,
      toneMap: spec.codec === 'h264' ? toneMapFor(video.range) : 'none',
    }
  })
}

/**
 * A copy's expected size before it exists: its kind's average rate over the file's runtime. A
 * file with no recorded runtime counts as zero.
 */
export function copyEstimateBytes(
  kind: CopyKindValue,
  durationMs: bigint | null,
): bigint {
  const spec = COPY_KIND_SPECS.find((candidate) => candidate.kind === kind)!
  return ((durationMs ?? 0n) * BigInt(spec.averageBitrate)) / 8000n
}

/** The expected size of every copy finished downloads will still add, for the library cap. */
export async function getCopiesInFlightBytes(db: DbOrTx): Promise<bigint> {
  let total = 0n
  for (const file of await listPendingCopies(db, new Date())) {
    for (const kind of file.pendingCopyKinds) {
      total += copyEstimateBytes(kind, file.durationMs)
    }
  }
  return total
}

/** The copies of a plan the file does not hold yet and that have not failed for it. */
function wantedCopies(
  plan: readonly PlannedCopy[],
  heldKinds: ReadonlySet<CopyKindValue>,
  failedKinds: readonly CopyKindValue[],
): PlannedCopy[] {
  return plan.filter(
    (copy) => !heldKinds.has(copy.kind) && !failedKinds.includes(copy.kind),
  )
}

/**
 * The copy kind a stored video variant fills, from its codec and size, or null when it is no
 * copy kind. Never asked of a file's original, which can look like a copy of itself.
 */
function copyKindOf(
  codec: VideoCodecValue | undefined,
  width: number,
  height: number,
): CopyKindValue | null {
  const tier = qualityTier(width, height)
  const spec = COPY_KIND_SPECS.find(
    (candidate) => candidate.codec === codec && candidate.tier === tier,
  )
  return spec?.kind ?? null
}

/**
 * Every matched media file that still wants copies, newest first. A file is left out while any
 * of its variants has no saved layout, since what it holds is not known until then.
 */
export async function listMediaFilesWantingCopies(
  db: DbOrTx,
  options?: CopyRuleOptions,
): Promise<MediaFileWantingCopies[]> {
  const files = await listCopyPlanMediaFiles(db)
  return files.flatMap((file) => {
    const wanted = planStoredCopies(file, options)?.wanted ?? []
    return wanted.length > 0 ? [{ mediaFileId: file.id, copies: wanted }] : []
  })
}

/**
 * A stored file's original as probed and the copies it still wants, or null while a variant has
 * no saved layout, since what the file holds is not known until then.
 */
export function planStoredCopies(
  file: CopyPlanMediaFile,
  options?: CopyRuleOptions,
): { original: ProbedVideo; wanted: PlannedCopy[] } | null {
  const original = storedVideo(file)
  const sizes = file.variants
    .slice(1)
    .map(({ layout }) =>
      layout?.width && layout.height
        ? { codec: layout.codec, width: layout.width, height: layout.height }
        : null,
    )
  if (!original || sizes.includes(null)) {
    return null
  }
  const held = new Set(
    sizes.flatMap((size) => {
      const kind =
        size && copyKindOf(videoCodecName(size.codec), size.width, size.height)
      return kind ? [kind] : []
    }),
  )
  return {
    original,
    wanted: wantedCopies(
      planCopies(original, options),
      held,
      file.failedCopyKinds,
    ),
  }
}

// The original's probe as its saved layout tells it. Dolby Vision 5 is named by its own
// sample entry, as in dvh1.05.06; other Dolby Vision keeps an HEVC entry and counts as HDR10.
// A file with no recorded duration, only an old hand upload, reads as 0 bits per second and so
// never gets the 4K HEVC copy.
function storedVideo(file: CopyPlanMediaFile): ProbedVideo | null {
  const layout = file.variants[0]?.layout
  const codec = videoCodecName(layout?.codec)
  if (!layout?.codec || !codec || !layout.width || !layout.height) {
    return null
  }
  const seconds = file.durationMs ? Number(file.durationMs) / 1000 : 0
  return {
    width: layout.width,
    height: layout.height,
    codec,
    range: layout.videoRange ?? 'sdr',
    dolbyVisionProfile: dolbyVisionProfile(layout.codec),
    bitrate: seconds > 0 ? (layout.sizeBytes * 8) / seconds : 0,
  }
}

function toneMapFor(range: VideoRangeValue): ToneMapValue {
  if (range === 'pq') return 'pq_to_sdr'
  if (range === 'hlg') return 'hlg_to_sdr'
  return 'none'
}

// H.264 4:2:0 needs even sizes. Rounding never passes the box, whose sides are even.
function evenSize(pixels: number): number {
  return Math.max(2, Math.round(pixels / 2) * 2)
}
