import {
  ASAP_MIN_GIB_PER_HOUR,
  ASAP_MIN_SEEDERS,
  ASAP_OLD_FILM_BEFORE_YEAR,
  ASAP_OLD_FILM_RESOLUTIONS,
  ASAP_RESOLUTIONS,
  ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR,
  BOTH_LANGUAGES_FIRST_RESOLUTIONS,
  DISC_RELEASE_TYPES,
  FALLBACK_LANGUAGE,
  INDIAN_LANGUAGES,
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
 * then falls back to the simple rule of 1080p, then 720p, then anything else. A thinly
 * seeded 4K torrent joins the 1080p tier when a strong 1080p one is on offer. Remuxes count
 * only for the 4K Remux preset. A release under its tier's full size per hour of runtime counts
 * for no tier and is marked as below the size floor, except in the Play now fallback, where it
 * counts down to the tier's minimum. Inside a tier, releases with the wanted audio
 * languages come first, then releases in a healthier seeder bucket. For shows, a release with
 * both wanted languages at 1080p or better goes ahead of every tier. The best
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
  const belowFloor = new Set<AddonCandidate>()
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
          null,
        )
      : rankForPlayNow(watchable, context)
  } else {
    ranked = rankByLadder(
      usable,
      { ...context, preset: context.preset },
      reasons,
      belowFloor,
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
    return {
      candidate,
      verdict: { kind, rank },
      ...(playNowReason ? { playNowReason } : {}),
      ...(belowFloor.has(candidate) ? { belowSizeFloor: true as const } : {}),
    }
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

interface WantedLanguages {
  main: string
  /** Null when the main audio is English and the original language is unknown. */
  second: string | null
  /** Whether a release that says only Dual or Multi Audio is taken to have both. */
  trustMultiAudio: boolean
}

// The languages ranking looks for, or null when none is set or an English title is in English.
function wantedLanguages(context: CandidateContext): WantedLanguages | null {
  const main = context.audioLanguage?.toLowerCase()
  const original = context.originalLanguage?.toLowerCase() ?? null
  if (!main || (main === FALLBACK_LANGUAGE && original === FALLBACK_LANGUAGE)) {
    return null
  }
  return {
    main,
    second: main === FALLBACK_LANGUAGE ? original : FALLBACK_LANGUAGE,
    // Dual Audio nearly always means the original language and English, so it says nothing
    // about a Hindi dub of a Japanese show. Indian releases mix Indian languages instead.
    trustMultiAudio:
      main === FALLBACK_LANGUAGE ||
      main === original ||
      (original !== null &&
        INDIAN_LANGUAGES.has(main) &&
        INDIAN_LANGUAGES.has(original)),
  }
}

// Stop accepts only the main audio; otherwise English and the original language join it.
function acceptedLanguages(context: CandidateContext): Set<string> {
  const main = wantedLanguages(context)?.main
  if (main && context.stopWhenAudioMissing) {
    return new Set([main])
  }
  const accepted = new Set([FALLBACK_LANGUAGE])
  if (context.originalLanguage) {
    accepted.add(context.originalLanguage.toLowerCase())
  }
  if (main) {
    accepted.add(main)
  }
  return accepted
}

function hasBothLanguages(
  candidate: AddonCandidate,
  wanted: WantedLanguages | null,
): boolean {
  // Nobody seeds a torrent with 0 seeders, so its languages must not win it a try.
  if (!wanted?.second || candidate.seeders === 0) {
    return false
  }
  const { languages } = candidate
  const namesMain = languages.includes(wanted.main)
  // One named language may be just the dub, but two without the main audio are the whole list.
  // Hindi may come from India's flag, which add-ons also put on Telugu or Tamil releases.
  const mayHaveMain =
    namesMain ||
    languages.length < 2 ||
    (INDIAN_LANGUAGES.has(wanted.main) && languages.includes('hi'))
  const multiHasMain =
    candidate.multiAudio && wanted.trustMultiAudio && mayHaveMain
  return multiHasMain || (namesMain && languages.includes(wanted.second))
}

// Both languages, then the main audio alone, then Dual or Multi Audio that may lack it, then
// no language hint, then only other languages.
function languageRank(
  candidate: AddonCandidate,
  wanted: WantedLanguages | null,
): number {
  if (wanted === null || hasBothLanguages(candidate, wanted)) {
    return 0
  }
  if (candidate.languages.includes(wanted.main)) {
    return 1
  }
  if (candidate.multiAudio) {
    return 2
  }
  return candidate.languages.length === 0 ? 3 : 4
}

/** Whether the candidate was found to lack the language when it was downloaded before. */
export function isKnownToLack(
  candidate: AddonCandidate,
  context: CandidateContext,
  language: string | null,
): boolean {
  const hash = candidateInfoHash(candidate)
  return (
    hash !== null &&
    language !== null &&
    (context.lackedAudio?.get(hash)?.has(language) ?? false)
  )
}

/**
 * Whether the candidate promises the audio a stored copy is missing: the main audio, or the
 * second language beside it. Direct links never do, since one found to lack the language could
 * not be remembered, and neither do releases marked bad or without seeders.
 */
export function offersMissingAudio(
  candidate: AddonCandidate,
  context: CandidateContext,
  missing: 'main' | 'second',
): boolean {
  if (
    candidateInfoHash(candidate) === null ||
    candidate.seeders === 0 ||
    isBadHash(candidate, context)
  ) {
    return false
  }
  const main = context.audioLanguage?.toLowerCase()
  return (
    hasBothLanguages(candidate, wantedLanguages(context)) ||
    (missing === 'main' &&
      main !== undefined &&
      candidate.languages.includes(main))
  )
}

// Array sort is stable, so ties beyond seeders keep the order the add-ons returned.
function rankForPlayNow(
  watchable: AddonCandidate[],
  context: CandidateContext,
): AddonCandidate[] {
  const wanted = wantedLanguages(context)
  const goesFirst = (candidate: AddonCandidate) =>
    context.bothLanguagesFirst === true &&
    candidate.resolution !== null &&
    BOTH_LANGUAGES_FIRST_RESOLUTIONS.has(candidate.resolution) &&
    hasBothLanguages(candidate, wanted)
  return [...watchable].sort(
    (a, b) =>
      Number(isBadHash(a, context)) - Number(isBadHash(b, context)) ||
      Number(!goesFirst(a)) - Number(!goesFirst(b)) ||
      Number(!playsDirectly(a)) - Number(!playsDirectly(b)) ||
      resolutionRank(a) - resolutionRank(b) ||
      languageRank(a, wanted) - languageRank(b, wanted) ||
      byHealth(a, b) ||
      byHistoryAndPack(a, b, context) ||
      bySeeders(a, b),
  )
}

// Ranks by a ladder preset. A remux matching no tier is dropped and recorded in reasons. A
// candidate that only its small size keeps out of a tier is recorded in belowFloor. With no
// belowFloor, small releases count for their tier.
function rankByLadder(
  usable: AddonCandidate[],
  context: CandidateContext & { preset: LadderPreset },
  reasons: Map<AddonCandidate, CandidateDropReason>,
  belowFloor: Set<AddonCandidate> | null,
): AddonCandidate[] {
  const tiers = stepDownFrom(context.preset)
  const wanted = wantedLanguages(context)
  const ranked = usable.flatMap((candidate) => {
    const tier = tiers.findIndex((rule) =>
      matchesRule(candidate, rule, context.runtimeMinutes, belowFloor === null),
    )
    if (tier === -1 && candidate.releaseType === 'remux') {
      reasons.set(candidate, 'release_type')
      return []
    }
    if (
      tier === -1 &&
      tiers.some((rule) => isSmallFor(candidate, rule, context.runtimeMinutes))
    ) {
      belowFloor?.add(candidate)
    }
    return [{ candidate, tier: tier === -1 ? tiers.length : tier }]
  })
  // In the 1080p tier, seeder health puts the strong release ahead of the thin 4K ones.
  const hdTier = tiers.indexOf(QUALITY_PRESETS['1080p'])
  const hasStrongHd = ranked.some(
    ({ candidate, tier }) =>
      tier === hdTier &&
      healthRank(candidate) === 0 &&
      !isBadHash(candidate, context),
  )
  if (hasStrongHd) {
    for (const entry of ranked) {
      if (entry.tier < hdTier && isThin4k(entry.candidate)) {
        entry.tier = hdTier
      }
    }
  }
  // No tier of the 720p preset is 1080p or better, so hdTier is -1 there and none goes first.
  const goesFirst = (entry: { candidate: AddonCandidate; tier: number }) =>
    context.bothLanguagesFirst === true &&
    entry.tier <= hdTier &&
    hasBothLanguages(entry.candidate, wanted)
  return ranked
    .sort((a, b) => {
      const rule = tiers[a.tier]
      const byLanguage =
        languageRank(a.candidate, wanted) - languageRank(b.candidate, wanted)
      // Outside every tier, resolution is the quality, so language and health wait for it.
      return (
        Number(isBadHash(a.candidate, context)) -
          Number(isBadHash(b.candidate, context)) ||
        Number(!goesFirst(a)) - Number(!goesFirst(b)) ||
        a.tier - b.tier ||
        (rule ? byLanguage || byHealth(a.candidate, b.candidate) : 0) ||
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
 * are not checked, only quality. Sizes are judged per hour of runtime, when it is known. A
 * release under a preset's full size matches it only when small releases count.
 */
export function matchPreset(
  candidate: AddonCandidate,
  runtimeMinutes: number | null,
  options: { smallCounts?: boolean } = {},
): LadderPreset | null {
  return (
    PRESET_LADDER.find((preset) =>
      matchesRule(
        candidate,
        QUALITY_PRESETS[preset],
        runtimeMinutes,
        options.smallCounts === true,
      ),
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

// A missing size or runtime skips the size band, since many names give neither. The band starts
// at the tier's full size, or at its minimum when small releases count.
function matchesRule(
  candidate: AddonCandidate,
  rule: QualityPresetRule,
  runtimeMinutes: number | null,
  smallCounts: boolean,
): boolean {
  const perHour = fileGibPerHour(candidate, runtimeMinutes)
  const floor = smallCounts ? rule.minGibPerHour : rule.fullSizeGibPerHour
  return (
    fitsRule(candidate, rule) &&
    (perHour === null || (perHour >= floor && perHour <= rule.maxGibPerHour))
  )
}

// True when the candidate is the tier's kind of release but under its full size per hour.
function isSmallFor(
  candidate: AddonCandidate,
  rule: QualityPresetRule,
  runtimeMinutes: number | null,
): boolean {
  const perHour = fileGibPerHour(candidate, runtimeMinutes)
  return (
    fitsRule(candidate, rule) &&
    perHour !== null &&
    perHour < rule.fullSizeGibPerHour
  )
}

// Everything a tier asks of a release except its size.
function fitsRule(candidate: AddonCandidate, rule: QualityPresetRule): boolean {
  return (
    !candidate.is3d &&
    !candidate.upscaled &&
    candidate.resolution !== null &&
    rule.resolutions.includes(candidate.resolution) &&
    rule.releaseTypes.includes(candidate.releaseType) &&
    rule.videoCodecs.includes(candidate.videoCodec)
  )
}

// Null when the size or runtime is unknown, or the size is a whole pack's: that measures the
// entire season or series, not one episode.
function fileGibPerHour(
  candidate: AddonCandidate,
  runtimeMinutes: number | null,
): number | null {
  return candidate.sizeBytes === null || candidate.sizeScope === 'pack'
    ? null
    : gibPerHour(candidate.sizeBytes, runtimeMinutes)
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

/**
 * A 4K torrent below the strong seeder bucket, too slow to be worth it over a strong 1080p
 * one. Unknown counts, as direct links have, are not thin.
 */
export function isThin4k(candidate: AddonCandidate): boolean {
  return (
    candidate.resolution === '2160p' &&
    candidate.seeders !== null &&
    healthRank(candidate) > 0
  )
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

/** Whether release history records the candidate's torrent as failed for this title. */
export function isBadHash(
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
