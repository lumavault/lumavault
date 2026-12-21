// The one rule for which quality copies a file gets. The downloader asks it with what it probed
// after conversion; the backfill sweep and the Portal read it over stored files.
import { listCopyPlanMediaFiles } from '#/data/cinema/media-file/get-copy-plan-media-file.js'
import type {
  CopyKindValue,
  CopyPlanMediaFile,
  MediaFileQuality,
} from '#/data/cinema/media-file/types.js'
import type { VideoRangeValue } from '#/data/cinema/object-layout/types.js'
import type { DbOrTx } from '#/db/index.js'
import { videoCodecName } from '#/routers/cinema/convert.js'

import {
  COPY_BUFFER_SECONDS,
  COPY_KIND_SPECS,
  HEVC_4K_COPY_ENABLED,
  HEVC_4K_COPY_MIN_SOURCE_BITRATE,
  TIER_MIN_SIZE,
} from './constants.js'

/** A quality tier, highest first. */
export type QualityTier = '4k' | '1080p' | '720p' | '480p'

const TIERS: readonly QualityTier[] = ['4k', '1080p', '720p', '480p']

// Dolby Vision profile 5 has no HDR10 base layer, so copies would come out in the wrong colours.
const DOLBY_VISION_NO_COPIES = 5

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
  hevc4k: boolean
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
  options: CopyRuleOptions = { hevc4k: HEVC_4K_COPY_ENABLED },
): PlannedCopy[] {
  if (video.dolbyVisionProfile === DOLBY_VISION_NO_COPIES) {
    return []
  }
  const tier = qualityTier(video.width, video.height)
  const rank = TIERS.indexOf(tier)
  // Smaller tiers always; the own tier too for a non-H.264 original, as its browser fallback.
  const wanted = COPY_KIND_SPECS.filter((spec) =>
    spec.codec === 'h264'
      ? TIERS.indexOf(spec.tier) > rank ||
        (spec.tier === tier && video.codec !== 'h264')
      : options.hevc4k &&
        tier === '4k' &&
        video.bitrate > HEVC_4K_COPY_MIN_SOURCE_BITRATE,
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

/** The copies of a plan the file does not hold yet and that have not failed for it. */
export function wantedCopies(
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
export function copyKindOf(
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
 * Every media file that still wants copies, newest first. Files whose original has no saved
 * layout yet are left out until it is saved.
 */
export async function listMediaFilesWantingCopies(
  db: DbOrTx,
  options?: CopyRuleOptions,
): Promise<MediaFileWantingCopies[]> {
  const files = await listCopyPlanMediaFiles(db)
  return files.flatMap((file) => {
    const original = storedVideo(file)
    if (!original) {
      return []
    }
    const held = new Set(
      file.variants.slice(1).flatMap(({ layout }) => {
        const kind =
          layout?.width && layout.height
            ? copyKindOf(
                videoCodecName(layout.codec),
                layout.width,
                layout.height,
              )
            : null
        return kind ? [kind] : []
      }),
    )
    const copies = wantedCopies(
      planCopies(original, options),
      held,
      file.failedCopyKinds,
    )
    return copies.length > 0 ? [{ mediaFileId: file.id, copies }] : []
  })
}

// The original's probe as its saved layout tells it. Dolby Vision 5 is named by its own
// sample entry, as in dvh1.05.06; other Dolby Vision keeps an HEVC entry and counts as HDR10.
function storedVideo(file: CopyPlanMediaFile): ProbedVideo | null {
  const layout = file.variants[0]?.layout
  const codec = videoCodecName(layout?.codec)
  if (!layout?.codec || !codec || !layout.width || !layout.height) {
    return null
  }
  const [entry, profile] = layout.codec.split('.')
  const dolbyVision = entry === 'dvh1' || entry === 'dvhe'
  const seconds = file.durationMs ? Number(file.durationMs) / 1000 : 0
  return {
    width: layout.width,
    height: layout.height,
    codec,
    range: layout.videoRange ?? 'sdr',
    dolbyVisionProfile: dolbyVision && profile ? Number(profile) : null,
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
