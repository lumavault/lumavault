import {
  NO_ART_RETRY,
  type ArtSlot,
  type ArtSlotRetry,
  type ArtSlotUpdate,
} from '#/data/cinema/art.js'
import { getEpisodesNeedingArt } from '#/data/cinema/episode/get-episode.js'
import {
  updateEpisodeArt,
  updateEpisodeArtRetry,
} from '#/data/cinema/episode/update-episode.js'
import { getMoviesNeedingArt } from '#/data/cinema/movie/get-movie.js'
import {
  updateMovieArt,
  updateMovieArtRetry,
} from '#/data/cinema/movie/update-movie.js'
import { getPeopleNeedingPhoto } from '#/data/cinema/person/get-person-photo.js'
import {
  updatePersonPhoto,
  updatePersonPhotoRetry,
} from '#/data/cinema/person/update-person-photo.js'
import { getSeriesNeedingArt } from '#/data/cinema/series/get-series.js'
import {
  updateSeriesArt,
  updateSeriesArtRetry,
} from '#/data/cinema/series/update-series.js'
import type { PageCursor } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { nextTryAfterFailure } from '#/lib/retry.js'
import type { ModuleContext } from '#/server/modules.js'
import { releaseObject, storeServerObject } from '#/services/quotas/index.js'

import { ART_GIVE_UP_FAILURES, ART_SYNC_BATCH_SIZE } from './constants.js'
import {
  ArtFetchError,
  fetchTmdbImage,
  type ArtKind,
  type FetchTmdbImageOptions,
} from './fetch.js'

export interface ArtSweepSummary {
  copied: number
  replaced: number
  cleared: number
  failed: number
  /** Slots whose image kept returning 404 or is too large, left alone until TMDB reports a new path. */
  gaveUp: number
  stoppedByRateLimit: boolean
}

export interface ArtSweepOptions extends FetchTmdbImageOptions {
  batchSize?: number
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

interface SlotState {
  path: string | null
  syncedPath: string | null
  objectId: string | null
  claimActive: boolean
  retry: ArtSlotRetry
}

interface SlotCommitResult {
  applied: boolean
  replacedObjectIds: string[]
}

type CommitSlotFn = (
  tx: DbOrTx,
  update: ArtSlotUpdate,
) => Promise<SlotCommitResult | null>

type SaveRetryFn = (retry: ArtSlotRetry) => Promise<void>

type SlotOutcome = 'copied' | 'replaced' | 'cleared' | 'noop'

function slotNeedsSync(slot: SlotState): boolean {
  if (slot.path !== null) {
    return !slot.claimActive || slot.syncedPath !== slot.path
  }
  return slot.objectId !== null || slot.syncedPath !== null
}

// Clearing is always due; copying waits out the slot's backoff and skips a dead path.
function slotIsDue(slot: SlotState, now: Date): boolean {
  if (slot.path === null) {
    return true
  }
  const { nextTryAt, gaveUpPath } = slot.retry
  return (nextTryAt === null || nextTryAt <= now) && gaveUpPath !== slot.path
}

function hasRetryState(retry: ArtSlotRetry): boolean {
  return (
    retry.failures > 0 || retry.nextTryAt !== null || retry.gaveUpPath !== null
  )
}

// Each failure doubles the wait before the next copy. A path that keeps returning 404 is
// dropped after ART_GIVE_UP_FAILURES tries, and one too large to store is dropped at once,
// since TMDB serves the same bytes on every try. The count resets so a new path starts fresh.
function retryAfterFailure(
  slot: SlotState,
  err: unknown,
  now: Date,
): ArtSlotRetry {
  const failures = slot.retry.failures + 1
  const notFound = err instanceof ArtFetchError && err.status === 404
  const tooLarge = err instanceof ArtFetchError && err.reason === 'too_large'
  if (tooLarge || (notFound && failures >= ART_GIVE_UP_FAILURES)) {
    return { ...NO_ART_RETRY, gaveUpPath: slot.path }
  }
  return {
    failures,
    nextTryAt: nextTryAfterFailure(failures, now),
    gaveUpPath: null,
  }
}

async function releaseBestEffort(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  objectIds: readonly string[],
  onError?: (err: unknown) => void,
): Promise<void> {
  for (const objectId of objectIds) {
    try {
      await releaseObject(ctx, objectId)
    } catch (err) {
      onError?.(err)
    }
  }
}

async function syncArtSlot(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  kind: ArtKind,
  slot: SlotState,
  commitSlot: CommitSlotFn,
  options: ArtSweepOptions,
): Promise<SlotOutcome> {
  if (!slotNeedsSync(slot)) {
    return 'noop'
  }

  // Clear stored art when TMDB no longer reports a path for this slot.
  if (slot.path === null) {
    const outcome = await ctx.db.transaction((tx) =>
      commitSlot(tx, { expectedPath: null, objectId: null, syncedPath: null }),
    )
    if (!outcome || !outcome.applied) {
      return 'noop'
    }
    await releaseBestEffort(ctx, outcome.replacedObjectIds, options.onError)
    return 'cleared'
  }

  const image = await fetchTmdbImage(kind, slot.path, options)
  const stored = await storeServerObject(ctx, {
    app: 'cinema',
    bytes: image.bytes,
    filename: image.filename,
    mimeType: image.mimeType,
  })

  let outcome: SlotCommitResult | null
  try {
    outcome = await ctx.db.transaction((tx) =>
      commitSlot(tx, {
        expectedPath: slot.path,
        objectId: stored.objectId,
        syncedPath: slot.path,
      }),
    )
  } catch (err) {
    // Release the newly uploaded object so a failed DB write leaves no orphan.
    await releaseBestEffort(ctx, [stored.objectId], options.onError)
    throw err
  }

  // Release the newly uploaded object if the row vanished or its TMDB path changed mid-fetch.
  if (!outcome || !outcome.applied) {
    await releaseBestEffort(ctx, [stored.objectId], options.onError)
    return 'noop'
  }

  // Release replaced art only after the database swap commits so viewers never see broken art.
  await releaseBestEffort(ctx, outcome.replacedObjectIds, options.onError)
  return outcome.replacedObjectIds.length > 0 ? 'replaced' : 'copied'
}

function recordOutcome(summary: ArtSweepSummary, outcome: SlotOutcome): void {
  if (outcome === 'copied') {
    summary.copied += 1
  } else if (outcome === 'replaced') {
    summary.replaced += 1
  } else if (outcome === 'cleared') {
    summary.cleared += 1
  }
}

async function runSlot(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  kind: ArtKind,
  slot: SlotState,
  commitSlot: CommitSlotFn,
  saveRetry: SaveRetryFn,
  options: ArtSweepOptions,
  summary: ArtSweepSummary,
): Promise<boolean> {
  const now = new Date((options.now ?? Date.now)())
  if (!slotNeedsSync(slot) || !slotIsDue(slot, now)) {
    return true
  }
  try {
    const outcome = await syncArtSlot(ctx, kind, slot, commitSlot, options)
    recordOutcome(summary, outcome)
    if (outcome !== 'noop' && hasRetryState(slot.retry)) {
      await saveRetry(NO_ART_RETRY)
    }
    return true
  } catch (err) {
    options.onError?.(err)
    summary.failed += 1
    // A rate limit is TMDB's outage, not this slot's, so it stops the pass without a backoff.
    if (err instanceof ArtFetchError && err.reason === 'rate_limited') {
      summary.stoppedByRateLimit = true
      return false
    }
    const retry = retryAfterFailure(slot, err, now)
    if (retry.gaveUpPath !== null) {
      summary.gaveUp += 1
    }
    await saveRetry(retry).catch((saveErr: unknown) =>
      options.onError?.(saveErr),
    )
    return true
  }
}

async function sweepPages<T extends { id: string; createdAt: Date }>(
  fetchPage: (after: PageCursor | undefined, limit: number) => Promise<T[]>,
  handleRow: (row: T) => Promise<boolean>,
  batchSize: number,
  shouldStop?: () => boolean,
): Promise<boolean> {
  let after: PageCursor | undefined
  while (!shouldStop?.()) {
    const page = await fetchPage(after, batchSize)
    if (page.length === 0) {
      return true
    }
    for (const row of page) {
      if (shouldStop?.()) {
        return false
      }
      const keepGoing = await handleRow(row)
      if (!keepGoing) {
        return false
      }
    }
    if (page.length < batchSize) {
      return true
    }
    const last = page[page.length - 1]!
    after = { createdAt: last.createdAt, id: last.id }
  }
  return false
}

interface PosterBackdropRow {
  id: string
  createdAt: Date
  posterPath: string | null
  posterSyncedPath: string | null
  posterObjectId: string | null
  posterClaimActive: boolean
  posterRetry: ArtSlotRetry
  backdropPath: string | null
  backdropSyncedPath: string | null
  backdropObjectId: string | null
  backdropClaimActive: boolean
  backdropRetry: ArtSlotRetry
  backdropFullSyncedPath: string | null
  backdropFullObjectId: string | null
  backdropFullClaimActive: boolean
  backdropFullRetry: ArtSlotRetry
}

type UpdatePosterBackdropFn = (
  tx: DbOrTx,
  id: string,
  input: Partial<Record<ArtSlot, ArtSlotUpdate>>,
) => Promise<{
  applied: Record<ArtSlot, boolean>
  replacedObjectIds: string[]
} | null>

type UpdatePosterBackdropRetryFn = (
  db: DbOrTx,
  id: string,
  slot: ArtSlot,
  retry: ArtSlotRetry,
) => Promise<void>

// Both backdrop slots copy the same TMDB path at different sizes.
function posterBackdropSlots(row: PosterBackdropRow): [ArtSlot, SlotState][] {
  return [
    [
      'poster',
      {
        path: row.posterPath,
        syncedPath: row.posterSyncedPath,
        objectId: row.posterObjectId,
        claimActive: row.posterClaimActive,
        retry: row.posterRetry,
      },
    ],
    [
      'backdrop',
      {
        path: row.backdropPath,
        syncedPath: row.backdropSyncedPath,
        objectId: row.backdropObjectId,
        claimActive: row.backdropClaimActive,
        retry: row.backdropRetry,
      },
    ],
    [
      'backdropFull',
      {
        path: row.backdropPath,
        syncedPath: row.backdropFullSyncedPath,
        objectId: row.backdropFullObjectId,
        claimActive: row.backdropFullClaimActive,
        retry: row.backdropFullRetry,
      },
    ],
  ]
}

async function syncPosterAndBackdrop(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  row: PosterBackdropRow,
  updateArt: UpdatePosterBackdropFn,
  updateRetry: UpdatePosterBackdropRetryFn,
  options: ArtSweepOptions,
  summary: ArtSweepSummary,
): Promise<boolean> {
  for (const [slot, state] of posterBackdropSlots(row)) {
    if (options.shouldStop?.()) {
      return false
    }
    const keepGoing = await runSlot(
      ctx,
      slot,
      state,
      async (tx, update) => {
        const res = await updateArt(tx, row.id, { [slot]: update })
        return res
          ? {
              applied: res.applied[slot],
              replacedObjectIds: res.replacedObjectIds,
            }
          : null
      },
      (retry) => updateRetry(ctx.db, row.id, slot, retry),
      options,
      summary,
    )
    if (!keepGoing) {
      return false
    }
  }
  return true
}

/**
 * Runs one pass over movies, series, episodes, and people whose TMDB art needs copying,
 * replacing, or clearing. Stores images in LumaVault and releases replaced art through the quota ledger.
 */
export async function copyPendingCinemaArt(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  options: ArtSweepOptions = {},
): Promise<ArtSweepSummary> {
  const batchSize = options.batchSize ?? ART_SYNC_BATCH_SIZE
  const summary: ArtSweepSummary = {
    copied: 0,
    replaced: 0,
    cleared: 0,
    failed: 0,
    gaveUp: 0,
    stoppedByRateLimit: false,
  }
  const now = () => new Date((options.now ?? Date.now)())

  const continueAfterMovies = await sweepPages(
    (after, limit) => getMoviesNeedingArt(ctx.db, { after, limit, now: now() }),
    (movie) =>
      syncPosterAndBackdrop(
        ctx,
        movie,
        updateMovieArt,
        updateMovieArtRetry,
        options,
        summary,
      ),
    batchSize,
    options.shouldStop,
  )
  if (!continueAfterMovies) {
    return summary
  }

  const continueAfterSeries = await sweepPages(
    (after, limit) => getSeriesNeedingArt(ctx.db, { after, limit, now: now() }),
    (series) =>
      syncPosterAndBackdrop(
        ctx,
        series,
        updateSeriesArt,
        updateSeriesArtRetry,
        options,
        summary,
      ),
    batchSize,
    options.shouldStop,
  )
  if (!continueAfterSeries) {
    return summary
  }

  const continueAfterEpisodes = await sweepPages(
    (after, limit) =>
      getEpisodesNeedingArt(ctx.db, { after, limit, now: now() }),
    async (episode) =>
      runSlot(
        ctx,
        'still',
        {
          path: episode.stillPath,
          syncedPath: episode.stillSyncedPath,
          objectId: episode.stillObjectId,
          claimActive: episode.stillClaimActive,
          retry: episode.stillRetry,
        },
        async (tx, still) => {
          const res = await updateEpisodeArt(tx, episode.id, { still })
          return res
            ? {
                applied: res.applied.still,
                replacedObjectIds: res.replacedObjectIds,
              }
            : null
        },
        (retry) => updateEpisodeArtRetry(ctx.db, episode.id, retry),
        options,
        summary,
      ),
    batchSize,
    options.shouldStop,
  )
  if (!continueAfterEpisodes) {
    return summary
  }

  await sweepPages(
    (after, limit) =>
      getPeopleNeedingPhoto(ctx.db, { after, limit, now: now() }),
    (person) =>
      runSlot(
        ctx,
        'photo',
        {
          path: person.photoPath,
          syncedPath: person.photoSyncedPath,
          objectId: person.photoObjectId,
          claimActive: person.photoClaimActive,
          retry: person.photoRetry,
        },
        (tx, photo) => updatePersonPhoto(tx, person.id, photo),
        (retry) => updatePersonPhotoRetry(ctx.db, person.id, retry),
        options,
        summary,
      ),
    batchSize,
    options.shouldStop,
  )

  return summary
}
