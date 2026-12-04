import { createEviction } from '#/data/cinema/eviction/create-eviction.js'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import type { EvictionFile } from '#/data/cinema/eviction/types.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  episodeDisplayTitle,
  removeMediaFile,
} from '#/services/cinema-library/index.js'
import {
  getCinemaLibraryStorage,
  type LibraryStorage,
} from '#/services/quotas/index.js'

import { EVICTION_START_PERCENT, EVICTION_STOP_PERCENT } from './constants.js'
import { rankEvictionCandidates } from './rank.js'

export interface EvictionSweepSummary {
  /** Null when no cap is set, so the pass did nothing. */
  capBytes: bigint | null
  usedBytesBefore: bigint
  usedBytesAfter: bigint
  evicted: number
  freedBytes: bigint
  /** Candidates that became protected or disappeared before they could be evicted. */
  skipped: number
  failed: number
}

export interface EvictionSweepOptions {
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

type SweepContext = Pick<ModuleContext, 'db' | 'gateway' | 'apps'>

/** True once library usage passes the start percent of a set cap. Upgrades pause while it is. */
export function evictionShouldStart(storage: LibraryStorage): boolean {
  return (
    storage.capBytes !== null &&
    storage.usedBytes * 100n > storage.capBytes * EVICTION_START_PERCENT
  )
}

/**
 * Runs one pass: when library usage passes the start percent of the cap, evicts the coldest
 * unprotected files until usage is under the stop percent. With no cap it does nothing.
 */
export async function evictColdFiles(
  ctx: SweepContext,
  options: EvictionSweepOptions = {},
): Promise<EvictionSweepSummary> {
  const now = options.now ?? (() => new Date())
  const storage = await getCinemaLibraryStorage(ctx)
  const summary: EvictionSweepSummary = {
    capBytes: storage.capBytes,
    usedBytesBefore: storage.usedBytes,
    usedBytesAfter: storage.usedBytes,
    evicted: 0,
    freedBytes: 0n,
    skipped: 0,
    failed: 0,
  }
  const cap = storage.capBytes
  if (cap === null || !evictionShouldStart(storage)) {
    return summary
  }

  const candidates = rankEvictionCandidates(
    await getEvictionFiles(ctx.db),
    now(),
  )
  for (const candidate of candidates) {
    if (
      summary.usedBytesAfter * 100n < cap * EVICTION_STOP_PERCENT ||
      options.shouldStop?.()
    ) {
      break
    }
    try {
      // Rank the file again on fresh data, which rechecks every protection.
      const [fresh] = rankEvictionCandidates(
        await getEvictionFiles(ctx.db, candidate.file.mediaFileId),
        now(),
      )
      if (!fresh) {
        summary.skipped += 1
        continue
      }
      // Accepted race: a playback link handed out between this recheck and the delete points
      // at a deleted object. The window is milliseconds on a title cold for weeks; the viewer
      // sees an error and the title shows as not available on reload.
      if (!(await removeMediaFile(ctx, fresh.file.mediaFileId))) {
        summary.skipped += 1
        continue
      }
      await createEviction(ctx.db, {
        movieId: fresh.file.movieId,
        episodeId: fresh.file.episodeId,
        displayTitle: evictionDisplayTitle(fresh.file),
        sizeBytes: fresh.sizeBytes,
        lastActivityAt: fresh.lastActivityAt,
      })
      summary.evicted += 1
      summary.freedBytes += fresh.sizeBytes
      summary.usedBytesAfter -= fresh.sizeBytes
    } catch (err) {
      options.onError?.(err)
      summary.failed += 1
    }
  }
  return summary
}

function evictionDisplayTitle(file: EvictionFile): string {
  if (file.movieTitle !== null) {
    return file.movieTitle
  }
  if (file.episode) {
    return episodeDisplayTitle(
      file.episode.seriesTitle,
      file.episode.seasonNumber,
      file.episode.episodeNumber,
    )
  }
  return file.filename
}
