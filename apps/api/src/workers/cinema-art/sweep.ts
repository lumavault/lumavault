import type { ArtSlotUpdate } from '#/data/cinema/art.js'
import { getEpisodesNeedingArt } from '#/data/cinema/episode/get-episode.js'
import { updateEpisodeArt } from '#/data/cinema/episode/update-episode.js'
import { getMoviesNeedingArt } from '#/data/cinema/movie/get-movie.js'
import { updateMovieArt } from '#/data/cinema/movie/update-movie.js'
import { getSeriesNeedingArt } from '#/data/cinema/series/get-series.js'
import { updateSeriesArt } from '#/data/cinema/series/update-series.js'
import type { PageCursor } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { releaseObject, storeServerObject } from '#/services/quotas/index.js'

import { ART_SYNC_BATCH_SIZE } from './constants.js'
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
}

interface SlotCommitResult {
  applied: boolean
  replacedObjectIds: string[]
}

type CommitSlotFn = (
  tx: DbOrTx,
  update: ArtSlotUpdate,
) => Promise<SlotCommitResult | null>

type SlotOutcome = 'copied' | 'replaced' | 'cleared' | 'noop'

function slotNeedsSync(slot: SlotState): boolean {
  if (slot.path !== null) {
    return !slot.claimActive || slot.syncedPath !== slot.path
  }
  return slot.objectId !== null || slot.syncedPath !== null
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
  options: ArtSweepOptions,
  summary: ArtSweepSummary,
): Promise<boolean> {
  if (!slotNeedsSync(slot)) {
    return true
  }
  try {
    const outcome = await syncArtSlot(ctx, kind, slot, commitSlot, options)
    recordOutcome(summary, outcome)
    return true
  } catch (err) {
    options.onError?.(err)
    summary.failed += 1
    if (err instanceof ArtFetchError && err.reason === 'rate_limited') {
      summary.stoppedByRateLimit = true
      return false
    }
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
  backdropPath: string | null
  backdropSyncedPath: string | null
  backdropObjectId: string | null
  backdropClaimActive: boolean
}

type UpdatePosterBackdropFn = (
  tx: DbOrTx,
  id: string,
  input: { poster?: ArtSlotUpdate; backdrop?: ArtSlotUpdate },
) => Promise<{
  applied: { poster: boolean; backdrop: boolean }
  replacedObjectIds: string[]
} | null>

async function syncPosterAndBackdrop(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  row: PosterBackdropRow,
  updateArt: UpdatePosterBackdropFn,
  options: ArtSweepOptions,
  summary: ArtSweepSummary,
): Promise<boolean> {
  const okPoster = await runSlot(
    ctx,
    'poster',
    {
      path: row.posterPath,
      syncedPath: row.posterSyncedPath,
      objectId: row.posterObjectId,
      claimActive: row.posterClaimActive,
    },
    async (tx, poster) => {
      const res = await updateArt(tx, row.id, { poster })
      return res
        ? {
            applied: res.applied.poster,
            replacedObjectIds: res.replacedObjectIds,
          }
        : null
    },
    options,
    summary,
  )
  if (!okPoster || options.shouldStop?.()) {
    return false
  }
  return runSlot(
    ctx,
    'backdrop',
    {
      path: row.backdropPath,
      syncedPath: row.backdropSyncedPath,
      objectId: row.backdropObjectId,
      claimActive: row.backdropClaimActive,
    },
    async (tx, backdrop) => {
      const res = await updateArt(tx, row.id, { backdrop })
      return res
        ? {
            applied: res.applied.backdrop,
            replacedObjectIds: res.replacedObjectIds,
          }
        : null
    },
    options,
    summary,
  )
}

/**
 * Runs one pass over movies, series, and episodes whose TMDB art needs copying, replacing,
 * or clearing. Stores images in LumaVault and releases replaced art through the quota ledger.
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
    stoppedByRateLimit: false,
  }

  const continueAfterMovies = await sweepPages(
    (after, limit) => getMoviesNeedingArt(ctx.db, { after, limit }),
    (movie) =>
      syncPosterAndBackdrop(ctx, movie, updateMovieArt, options, summary),
    batchSize,
    options.shouldStop,
  )
  if (!continueAfterMovies) {
    return summary
  }

  const continueAfterSeries = await sweepPages(
    (after, limit) => getSeriesNeedingArt(ctx.db, { after, limit }),
    (series) =>
      syncPosterAndBackdrop(ctx, series, updateSeriesArt, options, summary),
    batchSize,
    options.shouldStop,
  )
  if (!continueAfterSeries) {
    return summary
  }

  await sweepPages(
    (after, limit) => getEpisodesNeedingArt(ctx.db, { after, limit }),
    async (episode) =>
      runSlot(
        ctx,
        'still',
        {
          path: episode.stillPath,
          syncedPath: episode.stillSyncedPath,
          objectId: episode.stillObjectId,
          claimActive: episode.stillClaimActive,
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
        options,
        summary,
      ),
    batchSize,
    options.shouldStop,
  )

  return summary
}
