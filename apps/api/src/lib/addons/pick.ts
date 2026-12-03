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
} from './constants.js'
import type { AddonCandidate, CandidateContext } from './types.js'

const GIB = 1024 ** 3

/**
 * Drops candidates the request's mode refuses and orders the rest best first. When ready
 * keeps the simple rule. ASAP also applies the watchable floor and puts files a browser
 * plays directly first.
 */
export function rankCandidates(
  candidates: AddonCandidate[],
  context: CandidateContext,
): AddonCandidate[] {
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }
  const asap = context.mode === 'asap'
  // Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
  return candidates
    .filter(
      (candidate) =>
        isAcceptable(candidate, accepted) &&
        (!asap || isWatchable(candidate, context)),
    )
    .sort(
      (a, b) =>
        (asap ? Number(!playsDirectly(a)) - Number(!playsDirectly(b)) : 0) ||
        resolutionRank(a) - resolutionRank(b) ||
        (b.seeders ?? -1) - (a.seeders ?? -1),
    )
}

function isAcceptable(
  candidate: AddonCandidate,
  acceptedLanguages: ReadonlySet<string>,
): boolean {
  if (
    !candidate.titleMatch ||
    candidate.is3d ||
    candidate.upscaled ||
    (candidate.releaseType !== null &&
      SKIPPED_RELEASE_TYPES.has(candidate.releaseType))
  ) {
    return false
  }
  // Multi Audio releases often carry the original track without a flag for it.
  if (candidate.multiAudio || candidate.languages.length === 0) {
    return true
  }
  return candidate.languages.some((language) => acceptedLanguages.has(language))
}

// The ASAP floor on top of isAcceptable. Play now streams torrents only, through the relay.
function isWatchable(
  candidate: AddonCandidate,
  context: CandidateContext,
): boolean {
  if (
    candidate.source.kind !== 'torrent' ||
    (candidate.seeders ?? 0) < ASAP_MIN_SEEDERS ||
    candidate.sizeBytes === null ||
    (candidate.videoCodec !== null &&
      REENCODE_VIDEO_CODECS.has(candidate.videoCodec))
  ) {
    return false
  }
  const perHour = gibPerHour(candidate.sizeBytes, context.runtimeMinutes)
  if (perHour !== null && perHour < ASAP_MIN_GIB_PER_HOUR) {
    return false
  }
  const disc =
    candidate.releaseType !== null &&
    DISC_RELEASE_TYPES.has(candidate.releaseType)
  if (candidate.resolution === null) {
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
