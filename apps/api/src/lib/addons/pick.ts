import {
  ASAP_MIN_GIB_PER_HOUR,
  ASAP_MIN_SEEDERS,
  ASAP_OLD_FILM_BEFORE_YEAR,
  ASAP_OLD_FILM_RESOLUTIONS,
  ASAP_RESOLUTIONS,
  ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR,
  DISC_RELEASE_TYPES,
  FALLBACK_LANGUAGE,
  INGEST_REENCODE_VIDEO_CODECS,
  PREFERRED_RESOLUTIONS,
  PRESET_LADDER,
  QUALITY_PRESETS,
  REENCODE_VIDEO_CODECS,
  SKIPPED_RELEASE_TYPES,
} from './constants.js'
import type {
  AddonCandidate,
  CandidateContext,
  LadderPreset,
  QualityPresetRule,
} from './types.js'

const GIB = 1024 ** 3

/**
 * Drops candidates the preset refuses and orders the rest best first. Play now applies the
 * watchable floor and puts files a browser plays directly first. Any other preset ranks its
 * own matches first, then steps down the ladder, then falls back to the simple rule of
 * 1080p, then 720p, then anything else. Remuxes count only for the 4K Remux preset.
 */
export function rankCandidates(
  candidates: AddonCandidate[],
  context: CandidateContext,
): AddonCandidate[] {
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }
  const usable = candidates.filter(
    (candidate) =>
      isAcceptable(candidate, accepted) &&
      (context.preset === '4k_remux' || candidate.releaseType !== 'remux'),
  )
  // Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
  if (context.preset === 'play_now') {
    return usable
      .filter((candidate) => isWatchable(candidate, context))
      .sort(
        (a, b) =>
          Number(!playsDirectly(a)) - Number(!playsDirectly(b)) ||
          resolutionRank(a) - resolutionRank(b) ||
          bySeeders(a, b),
      )
  }

  const tiers = stepDownFrom(context.preset)
  const ranked = usable.flatMap((candidate) => {
    const tier = tiers.findIndex((rule) =>
      matchesRule(candidate, rule, context.runtimeMinutes),
    )
    return tier === -1 && candidate.releaseType === 'remux'
      ? []
      : [{ candidate, tier: tier === -1 ? tiers.length : tier }]
  })
  return ranked
    .sort((a, b) => {
      const rule = tiers[a.tier]
      return (
        a.tier - b.tier ||
        (context.relayFirst
          ? Number(!relayServable(a.candidate)) -
            Number(!relayServable(b.candidate))
          : 0) ||
        (rule
          ? rule.releaseTypes.indexOf(a.candidate.releaseType) -
              rule.releaseTypes.indexOf(b.candidate.releaseType) ||
            rule.videoCodecs.indexOf(a.candidate.videoCodec) -
              rule.videoCodecs.indexOf(b.candidate.videoCodec)
          : resolutionRank(a.candidate) - resolutionRank(b.candidate)) ||
        bySeeders(a.candidate, b.candidate)
      )
    })
    .map(({ candidate }) => candidate)
}

/**
 * The best preset a candidate matches, or null when it matches none. Language and title
 * are not checked, only quality. Sizes are judged per hour of runtime, when it is known.
 */
export function matchPreset(
  candidate: AddonCandidate,
  runtimeMinutes: number | null,
): LadderPreset | null {
  return (
    PRESET_LADDER.find((preset) =>
      matchesRule(candidate, QUALITY_PRESETS[preset], runtimeMinutes),
    ) ?? null
  )
}

/** True only when the first preset climbs above the second, as an upgrade must. */
export function isHigherPreset(
  preset: LadderPreset,
  than: LadderPreset,
): boolean {
  return PRESET_LADDER.indexOf(preset) < PRESET_LADDER.indexOf(than)
}

// The preset and every lower one, skipping 4K Remux unless it is the preset itself.
function stepDownFrom(preset: LadderPreset): QualityPresetRule[] {
  return PRESET_LADDER.slice(PRESET_LADDER.indexOf(preset))
    .filter((p) => p === preset || p !== '4k_remux')
    .map((p) => QUALITY_PRESETS[p])
}

// A missing size or runtime skips the size band, since many names give neither.
function matchesRule(
  candidate: AddonCandidate,
  rule: QualityPresetRule,
  runtimeMinutes: number | null,
): boolean {
  if (
    candidate.is3d ||
    candidate.upscaled ||
    candidate.resolution === null ||
    !rule.resolutions.includes(candidate.resolution) ||
    !rule.releaseTypes.includes(candidate.releaseType) ||
    !rule.videoCodecs.includes(candidate.videoCodec)
  ) {
    return false
  }
  const perHour =
    candidate.sizeBytes === null
      ? null
      : gibPerHour(candidate.sizeBytes, runtimeMinutes)
  return (
    perHour === null ||
    (perHour >= rule.minGibPerHour && perHour <= rule.maxGibPerHour)
  )
}

// The relay streams torrents only, and only video the ingest rule copies as is.
function relayServable(candidate: AddonCandidate): boolean {
  return (
    candidate.source.kind === 'torrent' &&
    (candidate.videoCodec === null ||
      !INGEST_REENCODE_VIDEO_CODECS.has(candidate.videoCodec))
  )
}

function bySeeders(a: AddonCandidate, b: AddonCandidate): number {
  return (b.seeders ?? -1) - (a.seeders ?? -1)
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

// The Play now floor on top of isAcceptable. Play now streams torrents only, through the relay.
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
