// Re-downloads fetch a stored title again at its own quality or better, at the lowest priority.
// One sweep queues them for files made by an older conversion rule, another for files that lack
// quality copies.
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type {
  DownloadJobRow,
  DownloadTarget,
  RedownloadReasonValue,
} from '#/data/cinema/download-job/types.js'
import { markDownloadJobUnavailable } from '#/data/cinema/download-job/update-unranked-download-job.js'
import type { QualityPresetValue } from '#/data/cinema/media-file/types.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { audioTitleOf } from '#/data/cinema/title-audio/audio-title.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import type { DbOrTx } from '#/db/index.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import {
  isHigherPreset,
  matchPreset,
  rankCandidates,
  STORED_CANDIDATE_COUNT,
  type AddonCandidate,
} from '#/lib/addons/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { episodeDisplayTitle } from '#/services/cinema-library/index.js'

import { candidateContextFor } from './candidate-context.js'
import {
  noLookupRedownloadReason,
  noReleaseAtTargetReason,
  REDOWNLOAD_JOB_PRIORITY,
} from './constants.js'
import { fetchSourceStreams, tmdbClientFor } from './fan-out.js'
import { loadQualitySettings } from './quality-settings.js'
import { toStoredCandidate } from './stored-candidate.js'

/** A stored file to fetch again, with the title its job carries. */
export interface RedownloadInput {
  target: DownloadTarget
  /** The movie title, or the series title for an episode. */
  title: string
  episodeTitle: string | null
  /** The stored copy's preset, null when it was never probed, which aims at the upgrade preset. */
  matchedPreset: QualityPresetValue | null
  /** The stored copy's runtime, null when it was never probed. */
  durationMs: bigint | null
}

/**
 * How queueing went: a job was created (queued, or ended Unavailable at once because nothing
 * reaches the target), the title already has an active job, or nothing reaches the target but a
 * source did not answer, so nothing was created and a later pass tries again.
 */
export type RedownloadOutcome =
  | { kind: 'created'; job: DownloadJobRow }
  | { kind: 'busy' }
  | { kind: 'waiting' }

/** True when a probed preset is the target or better. Anything meets the Play now floor. */
export function meetsPreset(
  preset: QualityPresetValue,
  target: QualityPresetValue,
): boolean {
  if (target === 'play_now') {
    return true
  }
  return preset !== 'play_now' && !isHigherPreset(target, preset)
}

/**
 * The audio a job replacing a title's stored copy asks for: the title's main audio language,
 * null for the original one, and never a fallback to another language.
 */
export async function replacementAudioChoice(
  db: DbOrTx,
  target: DownloadTarget,
) {
  const audio = await getTitleAudio(db, audioTitleOf(target))
  return {
    audioLanguage: audio?.language ?? null,
    whenAudioMissing: 'stop' as const,
  }
}

/**
 * Queues a lowest-priority re-download of a stored file, with the releases that reach its
 * preset (or the upgrade preset when it was never probed) or better. With no release at the target
 * the job ends Unavailable with the reason, but only once every enabled source has answered, since
 * the one that is down may have it. It asks for the title's main audio language and never falls
 * back to another one. onCreated runs in the job's transaction, so callers can record the job with
 * it atomically.
 */
export async function queueRedownload(
  ctx: ModuleContext,
  input: RedownloadInput,
  reason: Exclude<RedownloadReasonValue, 'missing_audio'>,
  onCreated?: (tx: DbOrTx, job: DownloadJobRow) => Promise<void>,
): Promise<RedownloadOutcome> {
  const settings = await loadQualitySettings(ctx.db)
  const preset = input.matchedPreset ?? settings.upgradePreset
  const results = await fetchSourceStreams(ctx, input.target)
  if (results?.length === 0) {
    return { kind: 'waiting' }
  }

  const sourceOf = new Map<AddonCandidate, SourceRow>()
  for (const r of results ?? []) {
    for (const candidate of r.candidates) {
      sourceOf.set(candidate, r.source)
    }
  }
  const audioChoice = await replacementAudioChoice(ctx.db, input.target)
  let kept: StoredCandidate[] = []
  let originalLanguage: string | null = null
  if (sourceOf.size > 0) {
    const context = await candidateContextFor(
      ctx.db,
      tmdbClientFor(ctx),
      input.target,
      { preset },
      audioChoice,
    )
    originalLanguage = context.originalLanguage
    // The stored copy's own duration judges sizes better than the TMDB runtime.
    const runtimeMinutes =
      input.durationMs === null
        ? context.runtimeMinutes
        : Number(input.durationMs) / 60_000
    kept = rankCandidates([...sourceOf.keys()], { ...context, runtimeMinutes })
      .candidates.filter((r) => r.verdict.kind !== 'dropped')
      .map((r) => r.candidate)
      // Ranked after the full-size ones, a small release is the last resort.
      .filter((c) =>
        meetsPreset(
          matchPreset(c, runtimeMinutes, { smallCounts: true }) ?? 'play_now',
          preset,
        ),
      )
      .slice(0, STORED_CANDIDATE_COUNT)
      .map((c) => toStoredCandidate(sourceOf.get(c)!, c))
  }
  if (kept.length === 0 && results?.some((r) => r.error !== null)) {
    return { kind: 'waiting' }
  }

  return ctx.db.transaction(async (tx) => {
    let job = await createDownloadJobIfNoneActive(tx, {
      target: input.target,
      displayTitle:
        input.target.kind === 'movie'
          ? input.title
          : episodeDisplayTitle(
              input.title,
              input.target.seasonNumber,
              input.target.episodeNumber,
            ),
      episodeTitle: input.episodeTitle,
      kind: 'redownload',
      redownloadReason: reason,
      priority: REDOWNLOAD_JOB_PRIORITY,
      mode: 'when_ready',
      ...audioChoice,
      // Ranked here rather than by the candidate worker, so the job needs it for its audio check.
      originalLanguage,
      // An empty list stays unranked, so the job can be ended below.
      ...(kept.length > 0 ? { candidates: kept } : {}),
      targetPreset: preset,
    })
    if (!job) {
      return { kind: 'busy' as const }
    }
    if (kept.length === 0) {
      const error =
        results === null
          ? noLookupRedownloadReason
          : noReleaseAtTargetReason(preset)
      job = (await markDownloadJobUnavailable(tx, job.id, job, error))!
      await createDownloadJobEvents(tx, [
        { jobId: job.id, kind: 'unavailable', details: { error } },
      ])
    }
    await onCreated?.(tx, job)
    return { kind: 'created' as const, job }
  })
}
