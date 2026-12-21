import {
  ASAP_MIN_GIB_PER_HOUR,
  ASAP_MIN_SEEDERS,
  ASAP_OLD_FILM_BEFORE_YEAR,
  ASAP_OLD_FILM_RESOLUTIONS,
  ASAP_RESOLUTIONS,
  ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR,
  DISC_RELEASE_TYPES,
  FALLBACK_LANGUAGE,
  PLAY_NOW_FALLBACK_PRESET,
  PREFERRED_RESOLUTIONS,
  PRESET_LADDER,
  QUALITY_PRESETS,
  REENCODE_VIDEO_CODECS,
  SEEDER_HEALTH_BUCKETS,
  SKIPPED_RELEASE_TYPES,
  STORED_CANDIDATE_COUNT,
} from './constants.js'
import type {
  AddonCandidate,
  CandidateContext,
  CandidateDropReason,
  CandidateRanking,
  LadderPreset,
  QualityPreset,
  QualityPresetRule,
  RankedCandidate,
  ShowLayoutEntry,
} from './types.js'

const GIB = 1024 ** 3

/**
 * Gives every offered candidate a verdict. Play now applies the watchable floor and puts
 * files a browser plays directly first; when nothing passes the floor it ranks by the When
 * ready preset instead, so the job still downloads a copy and the viewer waits for the
 * stored file. Any other preset ranks its own matches first, then steps down the ladder,
 * then falls back to the simple rule of 1080p, then 720p, then anything else. Remuxes count
 * only for the 4K Remux preset. Inside a tier, releases that hint at the chosen audio
 * language come first, then releases in a healthier seeder bucket. When the chosen language
 * is the title's original and not English, dual audio releases come before ones that name
 * only that language. The best
 * STORED_CANDIDATE_COUNT ranked are stored.
 */
export function rankCandidates(
  candidates: AddonCandidate[],
  context: CandidateContext,
): CandidateRanking {
  const accepted = acceptedLanguages(context)
  const reasons = new Map<AddonCandidate, CandidateDropReason>()
  for (const candidate of candidates) {
    const reason = acceptReason(candidate, accepted, context.preset)
    if (reason) {
      reasons.set(candidate, reason)
    }
  }
  const usable = candidates.filter((c) => !reasons.has(c))

  let ranked: AddonCandidate[]
  let usedFallback = false
  const floorReasons = new Map<AddonCandidate, CandidateDropReason>()
  if (context.preset === 'play_now') {
    for (const candidate of usable) {
      const reason = floorReason(candidate, context)
      if (reason) {
        floorReasons.set(candidate, reason)
      }
    }
    const watchable = usable.filter((c) => !floorReasons.has(c))
    usedFallback = watchable.length === 0 && usable.length > 0
    ranked = usedFallback
      ? rankByLadder(
          usable,
          { ...context, preset: PLAY_NOW_FALLBACK_PRESET },
          reasons,
        )
      : rankForPlayNow(watchable, context)
  } else {
    ranked = rankByLadder(
      usable,
      { ...context, preset: context.preset },
      reasons,
    )
  }
  if (!usedFallback) {
    for (const [candidate, reason] of floorReasons) {
      reasons.set(candidate, reason)
    }
  }

  const verdicts = ranked.map((candidate, index): RankedCandidate => {
    const rank = index + 1
    const kind = rank <= STORED_CANDIDATE_COUNT ? 'stored' : 'not_stored'
    const playNowReason = usedFallback ? floorReasons.get(candidate) : undefined
    return playNowReason
      ? { candidate, verdict: { kind, rank }, playNowReason }
      : { candidate, verdict: { kind, rank } }
  })
  // Dropped candidates keep the order the add-ons offered them.
  for (const candidate of candidates) {
    const reason = reasons.get(candidate)
    if (reason) {
      verdicts.push({ candidate, verdict: { kind: 'dropped', reason } })
    }
  }
  return { candidates: verdicts, usedFallback }
}

// The chosen audio language, or null when it is English or unset and ranking ignores it.
function chosenLanguage(context: CandidateContext): string | null {
  const language = context.audioLanguage?.toLowerCase() || null
  return language === FALLBACK_LANGUAGE ? null : language
}

// Stop accepts only the chosen language; otherwise English and the original language join it.
function acceptedLanguages(context: CandidateContext): Set<string> {
  const chosen = chosenLanguage(context)
  if (chosen && context.stopWhenAudioMissing) {
    return new Set([chosen])
  }
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }
  if (chosen) {
    accepted.add(chosen)
  }
  return accepted
}

// Dual audio is preferred only when the viewer chose the title's original language, so a
// Hindi request on a Japanese title does not fetch the Japanese and English pack first.
function prefersDual(
  context: CandidateContext,
  chosen: string | null,
): boolean {
  return chosen !== null && chosen === context.originalLanguage?.toLowerCase()
}

// A release that names the chosen language and English counts as dual, like a Multi release.
function isDual(candidate: AddonCandidate, chosen: string): boolean {
  return (
    candidate.multiAudio ||
    (candidate.languages.includes(chosen) &&
      candidate.languages.includes(FALLBACK_LANGUAGE))
  )
}

// A release with no language hint sits between the chosen language and other languages.
// When dual is preferred, dual releases rank 0 and chosen-language-only releases rank 1.
function languageRank(
  candidate: AddonCandidate,
  chosen: string | null,
  preferDual: boolean,
): number {
  if (chosen === null) {
    return 0
  }
  const dual = isDual(candidate, chosen)
  if (preferDual) {
    if (dual) {
      return 0
    }
    if (candidate.languages.includes(chosen)) {
      return 1
    }
    return candidate.languages.length === 0 ? 2 : 3
  }
  if (dual || candidate.languages.includes(chosen)) {
    return 0
  }
  return candidate.languages.length === 0 ? 1 : 2
}

// Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
function rankForPlayNow(
  watchable: AddonCandidate[],
  context: CandidateContext,
): AddonCandidate[] {
  const chosen = chosenLanguage(context)
  const preferDual = prefersDual(context, chosen)
  return [...watchable].sort(
    (a, b) =>
      Number(isBadHash(a, context)) - Number(isBadHash(b, context)) ||
      Number(!playsDirectly(a)) - Number(!playsDirectly(b)) ||
      resolutionRank(a) - resolutionRank(b) ||
      languageRank(a, chosen, preferDual) -
        languageRank(b, chosen, preferDual) ||
      byHealth(a, b) ||
      byHistoryAndPack(a, b, context) ||
      bySeeders(a, b),
  )
}

// Ranks by a ladder preset. A remux matching no tier is dropped and recorded in reasons.
function rankByLadder(
  usable: AddonCandidate[],
  context: CandidateContext & { preset: LadderPreset },
  reasons: Map<AddonCandidate, CandidateDropReason>,
): AddonCandidate[] {
  const tiers = stepDownFrom(context.preset)
  const chosen = chosenLanguage(context)
  const preferDual = prefersDual(context, chosen)
  const ranked = usable.flatMap((candidate) => {
    const tier = tiers.findIndex((rule) =>
      matchesRule(candidate, rule, context.runtimeMinutes),
    )
    if (tier === -1 && candidate.releaseType === 'remux') {
      reasons.set(candidate, 'release_type')
      return []
    }
    return [{ candidate, tier: tier === -1 ? tiers.length : tier }]
  })
  return ranked
    .sort((a, b) => {
      const rule = tiers[a.tier]
      const byLanguage =
        languageRank(a.candidate, chosen, preferDual) -
        languageRank(b.candidate, chosen, preferDual)
      // Outside every tier, resolution is the quality, so language and health wait for it.
      return (
        Number(isBadHash(a.candidate, context)) -
          Number(isBadHash(b.candidate, context)) ||
        a.tier - b.tier ||
        (rule ? byLanguage || byHealth(a.candidate, b.candidate) : 0) ||
        (context.relayFirst
          ? Number(!relayServable(a.candidate)) -
            Number(!relayServable(b.candidate))
          : 0) ||
        (rule
          ? byHistoryAndPack(a.candidate, b.candidate, context) ||
            rule.releaseTypes.indexOf(a.candidate.releaseType) -
              rule.releaseTypes.indexOf(b.candidate.releaseType) ||
            rule.videoCodecs.indexOf(a.candidate.videoCodec) -
              rule.videoCodecs.indexOf(b.candidate.videoCodec)
          : resolutionRank(a.candidate) - resolutionRank(b.candidate) ||
            byLanguage ||
            byHealth(a.candidate, b.candidate) ||
            byHistoryAndPack(a.candidate, b.candidate, context)) ||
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
  // A whole-pack sizeBytes measures the entire season or series, not one episode.
  const perHour =
    candidate.sizeBytes === null || candidate.sizeScope === 'pack'
      ? null
      : gibPerHour(candidate.sizeBytes, runtimeMinutes)
  return (
    perHour === null ||
    (perHour >= rule.minGibPerHour && perHour <= rule.maxGibPerHour)
  )
}

// The relay streams torrents only, and only video it can serve without re-encoding.
function relayServable(candidate: AddonCandidate): boolean {
  return (
    candidate.source.kind === 'torrent' &&
    (candidate.videoCodec === null ||
      !REENCODE_VIDEO_CODECS.has(candidate.videoCodec))
  )
}

function bySeeders(a: AddonCandidate, b: AddonCandidate): number {
  return (b.seeders ?? -1) - (a.seeders ?? -1)
}

function byHealth(a: AddonCandidate, b: AddonCandidate): number {
  return healthRank(a) - healthRank(b)
}

// The index of the candidate's seeder bucket, 0 for strong. Dead and unknown rank last.
function healthRank(candidate: AddonCandidate): number {
  const seeders = candidate.seeders ?? -1
  const bucket = SEEDER_HEALTH_BUCKETS.findIndex((min) => seeders >= min)
  return bucket === -1 ? SEEDER_HEALTH_BUCKETS.length : bucket
}

// The rules for every preset, checked in this order. Null when the candidate passes.
function acceptReason(
  candidate: AddonCandidate,
  acceptedLanguages: ReadonlySet<string>,
  preset: QualityPreset,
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
    (SKIPPED_RELEASE_TYPES.has(candidate.releaseType) ||
      (candidate.releaseType === 'remux' && preset !== '4k_remux'))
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

// The Play now floor on top of acceptReason. Play now streams torrents only, through the relay.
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
  const perHour =
    candidate.sizeScope === 'pack'
      ? null
      : gibPerHour(candidate.sizeBytes, context.runtimeMinutes)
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

function candidateInfoHash(candidate: AddonCandidate): string | null {
  return candidate.source.kind === 'torrent'
    ? candidate.source.infoHash.toLowerCase()
    : null
}

function isBadHash(
  candidate: AddonCandidate,
  context: CandidateContext,
): boolean {
  const hash = candidateInfoHash(candidate)
  return hash !== null && (context.badInfoHashes?.has(hash) ?? false)
}

function isPreferredHash(
  candidate: AddonCandidate,
  context: CandidateContext,
): boolean {
  const hash = candidateInfoHash(candidate)
  return hash !== null && (context.preferredInfoHashes?.has(hash) ?? false)
}

function isPack(candidate: AddonCandidate): boolean {
  return candidate.packScope === 'season' || candidate.packScope === 'series'
}

// Within the same quality tier: known-good info hash first, then matching show layout,
// then season or series packs ahead of single-episode torrents.
function byHistoryAndPack(
  a: AddonCandidate,
  b: AddonCandidate,
  context: CandidateContext,
): number {
  return (
    Number(!isPreferredHash(a, context)) -
      Number(!isPreferredHash(b, context)) ||
    layoutMatchRank(a, context) - layoutMatchRank(b, context) ||
    (context.preferSeasonPacks ? Number(!isPack(a)) - Number(!isPack(b)) : 0)
  )
}

function layoutMatchRank(
  candidate: AddonCandidate,
  context: CandidateContext,
): number {
  const preferred = context.preferredLayout
  if (!preferred) {
    return 2
  }
  const groupMatch =
    (candidate.releaseGroup !== null &&
      preferred.releaseGroups.has(candidate.releaseGroup.toLowerCase())) ||
    (candidate.bingeGroup !== null &&
      preferred.bingeGroups.has(candidate.bingeGroup))
  if (groupMatch) {
    return 0
  }
  if (
    preferred.layouts.some((layout) =>
      layoutMatchesCandidate(candidate, layout),
    )
  ) {
    return 1
  }
  return 2
}

function layoutMatchesCandidate(
  candidate: AddonCandidate,
  layout: ShowLayoutEntry,
): boolean {
  if (
    layout.releaseType === null &&
    layout.videoCodec === null &&
    layout.container === null
  ) {
    return false
  }
  if (
    layout.releaseType !== null &&
    candidate.releaseType !== layout.releaseType
  ) {
    return false
  }
  if (
    layout.videoCodec !== null &&
    candidate.videoCodec !== layout.videoCodec
  ) {
    return false
  }
  if (layout.container !== null && candidate.container !== layout.container) {
    return false
  }
  return true
}
