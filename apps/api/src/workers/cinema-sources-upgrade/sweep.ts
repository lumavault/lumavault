import { getAudioTracksByMediaFileIds } from '#/data/cinema/audio/get-audio-tracks.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { countActiveRedownloads } from '#/data/cinema/download-job/get-download-job.js'
import { getUpgradableMediaFiles } from '#/data/cinema/media-file/get-upgradable-media-file.js'
import type { QualityPresetValue } from '#/data/cinema/media-file/types.js'
import { setMediaFileUpgradeCheckedAt } from '#/data/cinema/media-file/update-media-file.js'
import { deletePendingRelease } from '#/data/cinema/pending-release/delete-pending-release.js'
import { getDuePendingReleaseObjectIds } from '#/data/cinema/pending-release/get-pending-release.js'
import { createQualitySettingsIfMissing } from '#/data/cinema/quality-settings/create-quality-settings.js'
import { getQualitySettings } from '#/data/cinema/quality-settings/get-quality-settings.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import {
  isKnownToLack,
  isThin4k,
  matchPreset,
  offersMissingAudio,
  rankCandidates,
  STORED_CANDIDATE_COUNT,
  type AddonCandidate,
} from '#/lib/addons/index.js'
import { wantedAudio } from '#/routers/cinema-sources/replacement-audio.js'
import type { ModuleContext } from '#/server/modules.js'
import { episodeDisplayTitle } from '#/services/cinema-library/index.js'
import {
  candidateContextFor,
  fetchSourceStreams,
  meetsPreset,
  MISSING_AUDIO_MIN_PRESET,
  REDOWNLOAD_JOB_PRIORITY,
  replacementAudioChoice,
  tmdbClientFor,
  toStoredCandidate,
} from '#/services/cinema-sources/index.js'
import {
  getCinemaLibraryStorage,
  releaseObject,
} from '#/services/quotas/index.js'
import { evictionShouldStart } from '#/workers/cinema-sources-eviction/index.js'

import {
  MISSING_AUDIO_ACTIVE_CAP,
  MISSING_AUDIO_MAX_AGE_MS,
  RELEASE_BATCH_SIZE,
  UPGRADE_BATCH_SIZE,
  UPGRADE_CHECK_INTERVAL_MS,
  UPGRADE_JOB_PRIORITY,
  UPGRADE_MAX_FILE_AGE_MS,
} from './constants.js'
import { climbs, planFiles, type PlannedFile } from './plan.js'

export interface UpgradeSweepSummary {
  /** Objects of replaced copies deleted this pass. */
  released: number
  /** True when the library was at the eviction threshold, so nothing was queued. */
  paused: boolean
  /** Files checked against the sources. */
  checked: number
  /** Upgrade jobs created. */
  queued: number
  /** Re-downloads created for an audio language the stored copy lacks. */
  queuedAudio: number
  /** Files left for a later pass because no source answered. */
  waiting: number
  failed: number
}

export interface UpgradeSweepOptions {
  batchSize?: number
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

type FileOutcome = 'queued' | 'queuedAudio' | 'checked' | 'waiting'

/**
 * Runs one pass: releases replaced copies whose links have expired, then, unless the library
 * is at the eviction threshold, queues a job for each downloaded file that lacks a wanted audio
 * language or is below the upgrade preset, and that a source offers a better copy of.
 */
export async function upgradeLowCopies(
  ctx: ModuleContext,
  options: UpgradeSweepOptions = {},
): Promise<UpgradeSweepSummary> {
  const now = options.now ?? (() => new Date())
  const summary: UpgradeSweepSummary = {
    released: 0,
    paused: false,
    checked: 0,
    queued: 0,
    queuedAudio: 0,
    waiting: 0,
    failed: 0,
  }

  // Release first, so freed space counts before the threshold check.
  for (const objectId of await getDuePendingReleaseObjectIds(
    ctx.db,
    now(),
    RELEASE_BATCH_SIZE,
  )) {
    if (options.shouldStop?.()) {
      return summary
    }
    try {
      // Release before dropping the row so a failed Gateway delete is retried next pass.
      await releaseObject(ctx, objectId)
      await deletePendingRelease(ctx.db, objectId)
      summary.released += 1
    } catch (err) {
      options.onError?.(err)
      summary.failed += 1
    }
  }

  if (evictionShouldStart(await getCinemaLibraryStorage(ctx))) {
    summary.paused = true
    return summary
  }

  await createQualitySettingsIfMissing(ctx.db)
  const settings = await getQualitySettings(ctx.db)
  if (!settings) {
    return summary
  }
  const at = now()
  const window = {
    upgradePreset: settings.upgradePreset,
    addedAfter: new Date(at.getTime() - UPGRADE_MAX_FILE_AGE_MS),
    audioAfter: new Date(at.getTime() - MISSING_AUDIO_MAX_AGE_MS),
  }
  const files = await getUpgradableMediaFiles(ctx.db, {
    ...window,
    checkedBefore: new Date(at.getTime() - UPGRADE_CHECK_INTERVAL_MS),
  })
  let audioRoom =
    MISSING_AUDIO_ACTIVE_CAP -
    (await countActiveRedownloads(ctx.db, 'missing_audio'))
  const planned = planFiles(
    files,
    await getAudioTracksByMediaFileIds(
      ctx.db,
      files.map((file) => file.mediaFileId),
    ),
    { ...window, searchAudio: audioRoom > 0 },
  ).slice(0, options.batchSize ?? UPGRADE_BATCH_SIZE)
  for (const plan of planned) {
    if (options.shouldStop?.()) {
      break
    }
    if (plan.missing && audioRoom <= 0) {
      continue
    }
    try {
      const outcome = await searchFile(ctx, plan, settings.upgradePreset, now())
      summary[outcome] += 1
      if (outcome === 'queuedAudio') {
        audioRoom -= 1
      }
      if (outcome === 'queued' || outcome === 'queuedAudio') {
        summary.checked += 1
      }
    } catch (err) {
      options.onError?.(err)
      summary.failed += 1
    }
  }
  return summary
}

/**
 * Asks every enabled source for the file's title and queues a job with no requests for the best
 * replacement: a re-download from releases that promise the language the file lacks, or else an
 * upgrade from ones at a higher preset. The job asks for the title's main audio language and
 * never falls back to another one. The check time is recorded whether or not a job is made,
 * but not when no source answered, so the file is tried again next pass.
 */
async function searchFile(
  ctx: ModuleContext,
  { file, missing, upgradable, keptSecond }: PlannedFile,
  upgradePreset: QualityPresetValue,
  now: Date,
): Promise<FileOutcome> {
  const results = await fetchSourceStreams(ctx, file.target)
  const answered = results?.filter((r) => r.error === null) ?? null
  if (answered?.length === 0) {
    return 'waiting'
  }

  const sourceOf = new Map<AddonCandidate, SourceRow>()
  for (const r of answered ?? []) {
    for (const candidate of r.candidates) {
      sourceOf.set(candidate, r.source)
    }
  }
  const audioChoice = await replacementAudioChoice(ctx.db, file.target)
  let withAudio: AddonCandidate[] = []
  let better: AddonCandidate[] = []
  let originalLanguage: string | null = null
  if (sourceOf.size > 0) {
    // The stored copy's own duration judges sizes better than the TMDB runtime.
    const runtimeMinutes = Number(file.durationMs) / 60_000
    const context = {
      ...(await candidateContextFor(
        ctx.db,
        tmdbClientFor(ctx),
        file.target,
        { preset: upgradePreset },
        audioChoice,
      )),
      runtimeMinutes,
    }
    originalLanguage = context.originalLanguage
    const wanted = wantedAudio(audioChoice.audioLanguage, originalLanguage)
    const ranked = rankCandidates([...sourceOf.keys()], context)
      .candidates.filter((r) => r.verdict.kind !== 'dropped')
      .map((r) => r.candidate)
      .filter((c) => !isKnownToLack(c, context, wanted.main))
    if (missing) {
      withAudio = ranked.filter(
        (c) =>
          offersMissingAudio(c, context, missing) &&
          !isKnownToLack(c, context, wanted[missing]) &&
          // Ranked after the full-size ones, a small release is the last resort.
          meetsPreset(
            matchPreset(c, runtimeMinutes, { smallCounts: true }) ?? 'play_now',
            MISSING_AUDIO_MIN_PRESET,
          ),
      )
    }
    if (upgradable) {
      better = ranked
        .filter((c) =>
          climbs(matchPreset(c, runtimeMinutes), file.matchedPreset),
        )
        // It would be refused once downloaded, on every check.
        .filter((c) => !isKnownToLack(c, context, keptSecond))
        // The file plays already, so a slow 4K torrent waits for more seeders.
        .filter((c) => !isThin4k(c))
    }
  }

  const forAudio = withAudio.length > 0
  const chosen = (forAudio ? withAudio : better).slice(
    0,
    STORED_CANDIDATE_COUNT,
  )
  let outcome: FileOutcome = 'checked'
  if (chosen.length > 0) {
    const job = await createDownloadJobIfNoneActive(ctx.db, {
      target: file.target,
      displayTitle:
        file.target.kind === 'movie'
          ? file.title
          : episodeDisplayTitle(
              file.title,
              file.target.seasonNumber,
              file.target.episodeNumber,
            ),
      episodeTitle: file.episodeTitle,
      ...(forAudio
        ? {
            kind: 'redownload',
            redownloadReason: 'missing_audio',
            priority: REDOWNLOAD_JOB_PRIORITY,
          }
        : { kind: 'upgrade', priority: UPGRADE_JOB_PRIORITY }),
      mode: 'when_ready',
      ...audioChoice,
      // Ranked here rather than by the candidate worker, so the job needs it for its audio check.
      originalLanguage,
      candidates: chosen.map((c) => toStoredCandidate(sourceOf.get(c)!, c)),
      targetPreset: upgradePreset,
    })
    if (job) {
      outcome = forAudio ? 'queuedAudio' : 'queued'
    }
  }
  await setMediaFileUpgradeCheckedAt(ctx.db, file.mediaFileId, now)
  return outcome
}
