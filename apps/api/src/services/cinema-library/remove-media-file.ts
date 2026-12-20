import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import { cancelActiveRedownloadJobs } from '#/data/cinema/download-job/update-download-job-status.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import { listMediaFileObjectIds } from '#/data/cinema/media-file/get-media-file-objects.js'
import {
  getMediaFileById,
  getOriginalMediaFileByTarget,
} from '#/data/cinema/media-file/get-media-file.js'
import type {
  MediaFileDetails,
  MediaFileTarget,
} from '#/data/cinema/media-file/types.js'
import { lockMediaFileById } from '#/data/cinema/media-file/update-media-file.js'
import { releaseObjectsBestEffort } from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import { recordAudit, type AuditActor } from '#/services/audit/index.js'
import { releaseObject } from '#/services/quotas/index.js'

/** The movie or episode a matched file belongs to, null for an unmatched file. */
function fileTarget(
  file: MediaFileDetails,
): { download: DownloadTarget; catalog: MediaFileTarget } | null {
  if (file.movie) {
    return {
      download: { kind: 'movie', tmdbMovieId: file.movie.tmdbId },
      catalog: { kind: 'movie', id: file.movie.id },
    }
  }
  if (file.episode && file.series) {
    return {
      download: {
        kind: 'episode',
        tmdbSeriesId: file.series.tmdbId,
        seasonNumber: file.episode.seasonNumber,
        episodeNumber: file.episode.episodeNumber,
      },
      catalog: { kind: 'episode', id: file.episode.id },
    }
  }
  return null
}

/** Cancels the title's queued or downloading re-download, recording who cancelled it. */
async function cancelRedownload(
  ctx: Pick<ModuleContext, 'db'>,
  target: DownloadTarget,
  actor: AuditActor | undefined,
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const cancelled = await cancelActiveRedownloadJobs(tx, target)
    await createDownloadJobEvents(
      tx,
      cancelled.map((job) => ({
        jobId: job.id,
        kind: 'cancelled' as const,
        details: { bySuperAdmin: actor !== undefined },
        ...(actor?.actorUserId ? { userId: actor.actorUserId } : {}),
      })),
    )
  })
}

/**
 * Removes a media file from the shared library: cancels the title's re-download, releases every
 * object it owns, then deletes the row. The catalog entry, art, and watch progress stay. Used by
 * the Portal's Delete file and by eviction, so both remove files the same way. Returns false
 * when no such file. With an actor, the delete is audited as a manual one in the same
 * transaction. Eviction records its own row.
 */
export async function removeMediaFile(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  mediaFileId: string,
  actor?: AuditActor,
): Promise<boolean> {
  const existing = await getMediaFileById(ctx.db, mediaFileId)
  if (!existing) {
    return false
  }

  // Cancelled before anything is released, so a re-download finishing now finds its lease gone
  // and cannot put the title back.
  const target = fileTarget(existing)
  if (target) {
    await cancelRedownload(ctx, target.download, actor)
    // A finish that committed first has swapped this file for one that keeps its added time,
    // so remove that one instead. A file matched to the title some other way is left alone.
    if (!(await getMediaFileById(ctx.db, mediaFileId))) {
      const swapped = await getOriginalMediaFileByTarget(ctx.db, target.catalog)
      const next = swapped.status === 'ok' ? swapped.source.file : null
      if (next && next.addedAt.getTime() === existing.file.addedAt.getTime()) {
        return removeMediaFile(ctx, next.id, actor)
      }
      return false
    }
  }

  const released = new Set<string>()
  // Release objects before deleting the row so a failed Gateway delete stays retryable.
  for (const objectId of await listMediaFileObjectIds(ctx.db, mediaFileId)) {
    await releaseObject(ctx, objectId)
    released.add(objectId)
  }

  // Lock the media file row while deleting so any object attached concurrently is caught.
  const deleted = await ctx.db.transaction(async (tx) => {
    const locked = await lockMediaFileById(tx, mediaFileId)
    if (!locked) {
      return null
    }
    const remaining = await listMediaFileObjectIds(tx, mediaFileId)
    await deleteMediaFile(tx, mediaFileId)
    if (actor) {
      await recordAudit(tx, actor, {
        action: 'cinema.media_file_delete',
        targetType: 'media_file',
        targetId: mediaFileId,
        before: {
          filename: locked.filename,
          sizeBytes: existing.sizeBytes,
          movieId: locked.movieId,
          episodeId: locked.episodeId,
        },
      })
    }
    return remaining.filter((id) => !released.has(id))
  })

  if (deleted && deleted.length > 0) {
    await releaseObjectsBestEffort(ctx, deleted, {
      media_file_id: mediaFileId,
    })
  }
  return deleted !== null
}
