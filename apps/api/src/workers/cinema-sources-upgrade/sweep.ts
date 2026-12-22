import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { getUpgradableMediaFiles } from '#/data/cinema/media-file/get-upgradable-media-file.js'
import type {
  QualityPresetValue,
  UpgradableMediaFile,
} from '#/data/cinema/media-file/types.js'
import { setMediaFileUpgradeCheckedAt } from '#/data/cinema/media-file/update-media-file.js'
import { deletePendingRelease } from '#/data/cinema/pending-release/delete-pending-release.js'
import { getDuePendingReleaseObjectIds } from '#/data/cinema/pending-release/get-pending-release.js'
import { createQualitySettingsIfMissing } from '#/data/cinema/quality-settings/create-quality-settings.js'
import { getQualitySettings } from '#/data/cinema/quality-settings/get-quality-settings.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { audioTitleOf } from '#/data/cinema/title-audio/audio-title.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import {
  isHigherPreset,
  isThin4k,
  matchPreset,
  rankCandidates,
  STORED_CANDIDATE_COUNT,
  type AddonCandidate,
  type LadderPreset,
} from '#/lib/addons/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { episodeDisplayTitle } from '#/services/cinema-library/index.js'
import {
  candidateContextFor,
  fetchSourceStreams,
  tmdbClientFor,
  toStoredCandidate,
} from '#/services/cinema-sources/index.js'
import {
  getCinemaLibraryStorage,
  releaseObject,
} from '#/services/quotas/index.js'
import { evictionShouldStart } from '#/workers/cinema-sources-eviction/index.js'

import {
  RELEASE_BATCH_SIZE,
  UPGRADE_BATCH_SIZE,
  UPGRADE_CHECK_INTERVAL_MS,
  UPGRADE_JOB_PRIORITY,
  UPGRADE_MAX_FILE_AGE_MS,
} from './constants.js'

export interface UpgradeSweepSummary {
  /** Objects of replaced copies deleted this pass. */
  released: number
  /** True when the library was at the eviction threshold, so nothing was queued. */
  paused: boolean
  /** Files checked against the sources. */
  checked: number
  /** Upgrade jobs created. */
  queued: number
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

type FileOutcome = 'queued' | 'checked' | 'waiting'

/**
 * Runs one pass: releases replaced copies whose links have expired, then, unless the library
 * is at the eviction threshold, queues an upgrade job for each downloaded file below the
 * upgrade preset that a source offers a better copy of.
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
  const files = await getUpgradableMediaFiles(ctx.db, {
    upgradePreset: settings.upgradePreset,
    addedAfter: new Date(at.getTime() - UPGRADE_MAX_FILE_AGE_MS),
    checkedBefore: new Date(at.getTime() - UPGRADE_CHECK_INTERVAL_MS),
    limit: options.batchSize ?? UPGRADE_BATCH_SIZE,
  })
  for (const file of files) {
    if (options.shouldStop?.()) {
      break
    }
    try {
      const outcome = await upgradeFile(
        ctx,
        file,
        settings.upgradePreset,
        now(),
      )
      summary[outcome] += 1
      if (outcome === 'queued') {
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
 * Asks every enabled source for the file's title and queues a job with no requests when one
 * offers a copy at a higher preset. The job asks for the title's main audio language and never
 * falls back to another one. The check time is recorded whether or not a job is made,
 * but not when no source answered, so the file is tried again next pass.
 */
async function upgradeFile(
  ctx: ModuleContext,
  file: UpgradableMediaFile,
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
  const audio = await getTitleAudio(ctx.db, audioTitleOf(file.target))
  const audioChoice = {
    audioLanguage: audio?.language ?? null,
    whenAudioMissing: 'stop' as const,
  }
  let better: AddonCandidate[] = []
  let originalLanguage: string | null = null
  if (sourceOf.size > 0) {
    const context = await candidateContextFor(
      ctx.db,
      tmdbClientFor(ctx),
      file.target,
      { preset: upgradePreset },
      audioChoice,
    )
    originalLanguage = context.originalLanguage
    // The stored copy's own duration judges sizes better than the TMDB runtime.
    const runtimeMinutes = Number(file.durationMs) / 60_000
    better = rankCandidates([...sourceOf.keys()], {
      ...context,
      runtimeMinutes,
    })
      .candidates.filter((r) => r.verdict.kind !== 'dropped')
      .map((r) => r.candidate)
      .filter((c) => climbs(matchPreset(c, runtimeMinutes), file.matchedPreset))
      // The file plays already, so a slow 4K torrent waits for more seeders.
      .filter((c) => !isThin4k(c))
      .slice(0, STORED_CANDIDATE_COUNT)
  }

  let outcome: FileOutcome = 'checked'
  if (better.length > 0) {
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
      kind: 'upgrade',
      priority: UPGRADE_JOB_PRIORITY,
      mode: 'when_ready',
      ...audioChoice,
      // Ranked here rather than by the candidate worker, so the job needs it for its audio check.
      originalLanguage,
      candidates: better.map((c) => toStoredCandidate(sourceOf.get(c)!, c)),
    })
    if (job) {
      outcome = 'queued'
    }
  }
  await setMediaFileUpgradeCheckedAt(ctx.db, file.mediaFileId, now)
  return outcome
}

// Only climbing presets is an upgrade. A stored Play now copy is below every ladder preset.
function climbs(
  candidate: LadderPreset | null,
  stored: QualityPresetValue,
): boolean {
  if (candidate === null) {
    return false
  }
  return stored === 'play_now' || isHigherPreset(candidate, stored)
}
