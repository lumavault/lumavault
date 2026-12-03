import {
  FALLBACK_LANGUAGE,
  PREFERRED_RESOLUTIONS,
  SKIPPED_RELEASE_TYPES,
} from './constants.js'
import type { AddonCandidate, CandidateContext } from './types.js'

/**
 * Drops candidates the simple rule refuses and orders the rest best first.
 * Track C replaces this rule with quality profiles, so callers rely only on this function.
 */
export function rankCandidates(
  candidates: AddonCandidate[],
  context: CandidateContext,
): AddonCandidate[] {
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }
  // Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
  return candidates
    .filter((candidate) => isAcceptable(candidate, accepted))
    .sort(
      (a, b) =>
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

function resolutionRank(candidate: AddonCandidate): number {
  const index =
    candidate.resolution === null
      ? -1
      : PREFERRED_RESOLUTIONS.indexOf(candidate.resolution)
  return index === -1 ? PREFERRED_RESOLUTIONS.length : index
}
