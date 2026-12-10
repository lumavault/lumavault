import { createEviction } from '#/data/cinema/eviction/create-eviction.js'
import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
import type { EvictionFile } from '#/data/cinema/eviction/types.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  recordAudit,
  SYSTEM_ACTOR,
  type AuditActor,
} from '#/services/audit/index.js'
import {
  episodeDisplayTitle,
  removeMediaFile,
} from '#/services/cinema-library/index.js'
import {
  getCinemaLibraryStorage,
  type LibraryStorage,
} from '#/services/quotas/index.js'

import {
  EVICTION_START_PERCENT,
  EVICTION_STOP_PERCENT,
  USAGE_WINDOW_MS,
} from './constants.js'
import { rankEvictionCandidates } from './rank.js'

export interface EvictionSweepSummary {
  /** Null when no cap is set, so the pass did nothing. */
  capBytes: bigint | null
  usedBytesBefore: bigint
  usedBytesAfter: bigint
  evicted: number
  freedBytes: bigint
  /** Candidates that disappeared before they could be evicted. */
  skipped: number
  failed: number
}

export interface EvictionSweepOptions {
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
  /** Who started the pass, recorded on each eviction. Defaults to the server itself. */
  actor?: AuditActor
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
 * Runs one pass: when library usage passes the start percent of the cap, evicts the file with
 * the lowest keep score, one at a time, until usage is under the stop percent or only
 * hard-blocked files are left. With no cap it does nothing.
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

  // Files that disappeared or failed this pass, so the next ranking does not pick them again.
  const passedOver = new Set<string>()
  while (
    summary.usedBytesAfter * 100n >= cap * EVICTION_STOP_PERCENT &&
    !options.shouldStop?.()
  ) {
    // Reload and rank every file before each delete: the load rechecks the hard blocks, and
    // each eviction can change the order.
    const at = now()
    const files = await getEvictionFiles(
      ctx.db,
      new Date(at.getTime() - USAGE_WINDOW_MS),
    )
    // Rank every file, so ones passed over still count toward charges and usage.
    const next = rankEvictionCandidates(files, at).find(
      (c) => !passedOver.has(c.file.mediaFileId),
    )
    if (!next) {
      // Only hard-blocked files are left; a later pass retries once they are free.
      break
    }
    passedOver.add(next.file.mediaFileId)
    try {
      // Accepted race: a playback link handed out between this load and the delete points
      // at a deleted object. The window is milliseconds on a cold title; the viewer sees an
      // error and the title shows as not available on reload.
      if (!(await removeMediaFile(ctx, next.file.mediaFileId))) {
        summary.skipped += 1
        continue
      }
      await ctx.db.transaction(async (tx) => {
        const eviction = await createEviction(tx, {
          movieId: next.file.movieId,
          episodeId: next.file.episodeId,
          displayTitle: evictionDisplayTitle(next.file),
          sizeBytes: next.sizeBytes,
          lastActivityAt: next.lastActivityAt,
          keepScore: next.keep.score,
          factors: next.keep.factors,
        })
        await recordAudit(tx, options.actor ?? SYSTEM_ACTOR, {
          action: 'cinema.media_file_evict',
          targetType: 'media_file',
          targetId: next.file.mediaFileId,
          before: {
            displayTitle: eviction.displayTitle,
            sizeBytes: eviction.sizeBytes,
          },
          after: { evictionId: eviction.id },
        })
      })
      summary.evicted += 1
      summary.freedBytes += next.sizeBytes
      summary.usedBytesAfter -= next.sizeBytes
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
