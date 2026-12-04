import {
  ASAP_MIN_GIB_PER_HOUR,
  ASAP_MIN_SEEDERS,
  ASAP_OLD_FILM_BEFORE_YEAR,
  ASAP_OLD_FILM_RESOLUTIONS,
  ASAP_RESOLUTIONS,
  ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR,
  DISC_RELEASE_TYPES,
  FALLBACK_LANGUAGE,
  PREFERRED_RESOLUTIONS,
  REENCODE_VIDEO_CODECS,
  SKIPPED_RELEASE_TYPES,
  STORED_CANDIDATE_COUNT,
} from './constants.js'
import type {
  AddonCandidate,
  CandidateContext,
  CandidateDropReason,
  CandidateRanking,
  RankedCandidate,
} from './types.js'

const GIB = 1024 ** 3

/**
 * Gives every offered candidate a verdict. When ready keeps the simple rule. ASAP also
 * applies the watchable floor and puts files a browser plays directly first; when nothing
 * passes the floor it falls back to When ready rules, so the job still downloads a copy and
 * the viewer waits for the stored file. The best STORED_CANDIDATE_COUNT ranked are stored.
 */
export function rankCandidates(
  candidates: AddonCandidate[],
  context: CandidateContext,
): CandidateRanking {
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }

  const asap = context.mode === 'asap'
  const baseReasons = new Map<AddonCandidate, CandidateDropReason>()
  const floorReasons = new Map<AddonCandidate, CandidateDropReason>()
  for (const candidate of candidates) {
    const base = acceptReason(candidate, accepted)
    const floor = base || !asap ? null : floorReason(candidate, context)
    if (base) {
      baseReasons.set(candidate, base)
    } else if (floor) {
      floorReasons.set(candidate, floor)
    }
  }

  const acceptable = candidates.filter((c) => !baseReasons.has(c))
  let survivors = acceptable.filter((c) => !floorReasons.has(c))
  const usedFallback = survivors.length === 0 && floorReasons.size > 0
  if (usedFallback) {
    survivors = acceptable
  }

  const directFirst = asap && !usedFallback
  // Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
  const ranked = [...survivors]
    .sort(
      (a, b) =>
        (directFirst ? Number(!playsDirectly(a)) - Number(!playsDirectly(b)) : 0) ||
        resolutionRank(a) - resolutionRank(b) ||
        (b.seeders ?? -1) - (a.seeders ?? -1),
    )
    .map((candidate, index): RankedCandidate => {
      const rank = index + 1
      const kind = rank <= STORED_CANDIDATE_COUNT ? 'stored' : 'not_stored'
      const playNowReason = usedFallback
        ? floorReasons.get(candidate)
        : undefined
      return playNowReason
        ? { candidate, verdict: { kind, rank }, playNowReason }
        : { candidate, verdict: { kind, rank } }
    })

  const dropped = candidates.flatMap((candidate): RankedCandidate[] => {
    const reason =
      baseReasons.get(candidate) ??
      (usedFallback ? undefined : floorReasons.get(candidate))
    return reason ? [{ candidate, verdict: { kind: 'dropped', reason } }] : []
  })
  return { candidates: [...ranked, ...dropped], usedFallback }
}

// The rules for both modes, checked in this order. Null when the candidate passes.
function acceptReason(
  candidate: AddonCandidate,
  acceptedLanguages: ReadonlySet<string>,
): CandidateDropReason | null {
  if (!candidate.titleMatch) {
    return 'wrong_title'
  }
  if (candidate.is3d) {
    return 'stereo_3d'
  }
  if (candidate.upscaled) {
    return 'upscaled'
  }
  if (
    candidate.releaseType !== null &&
    SKIPPED_RELEASE_TYPES.has(candidate.releaseType)
  ) {
    return 'release_type'
  }
  // Multi Audio releases often carry the original track without a flag for it.
  if (
    candidate.multiAudio ||
    candidate.languages.length === 0 ||
    candidate.languages.some((language) => acceptedLanguages.has(language))
  ) {
    return null
  }
  return 'language'
}

// The ASAP floor on top of acceptReason. Play now streams torrents only, through the relay.
function floorReason(
  candidate: AddonCandidate,
  context: CandidateContext,
): CandidateDropReason | null {
  if (candidate.source.kind !== 'torrent') {
    return 'not_torrent'
  }
  if ((candidate.seeders ?? 0) < ASAP_MIN_SEEDERS) {
    return 'few_seeders'
  }
  if (candidate.sizeBytes === null) {
    return 'unknown_size'
  }
  if (
    candidate.videoCodec !== null &&
    REENCODE_VIDEO_CODECS.has(candidate.videoCodec)
  ) {
    return 'needs_reencode'
  }
  const perHour = gibPerHour(candidate.sizeBytes, context.runtimeMinutes)
  if (perHour !== null && perHour < ASAP_MIN_GIB_PER_HOUR) {
    return 'low_bitrate'
  }
  return resolutionPasses(candidate, context, perHour) ? null : 'low_resolution'
}

function resolutionPasses(
  candidate: AddonCandidate,
  context: CandidateContext,
  perHour: number | null,
): boolean {
  if (candidate.resolution === null) {
    const disc =
      candidate.releaseType !== null &&
      DISC_RELEASE_TYPES.has(candidate.releaseType)
    return (
      disc &&
      perHour !== null &&
      perHour >= ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR
    )
  }
  if (ASAP_RESOLUTIONS.has(candidate.resolution)) {
    return true
  }
  const oldFilm =
    context.releaseYear !== null &&
    context.releaseYear < ASAP_OLD_FILM_BEFORE_YEAR
  return (
    oldFilm &&
    (ASAP_OLD_FILM_RESOLUTIONS.has(candidate.resolution) ||
      candidate.releaseType === 'dvd')
  )
}

// MP4 with H.264 video and AAC audio plays in every browser without the relay's HLS path.
function playsDirectly(candidate: AddonCandidate): boolean {
  return (
    candidate.container === 'mp4' &&
    candidate.videoCodec === 'h264' &&
    candidate.audioCodec === 'aac'
  )
}

function gibPerHour(
  sizeBytes: number,
  runtimeMinutes: number | null,
): number | null {
  if (runtimeMinutes === null || runtimeMinutes <= 0) {
    return null
  }
  return sizeBytes / GIB / (runtimeMinutes / 60)
}

function resolutionRank(candidate: AddonCandidate): number {
  const index =
    candidate.resolution === null
      ? -1
      : PREFERRED_RESOLUTIONS.indexOf(candidate.resolution)
  return index === -1 ? PREFERRED_RESOLUTIONS.length : index
}
