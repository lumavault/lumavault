import { listAudioTrackObjectIdsByMediaFileIds } from '#/data/cinema/audio/get-audio-tracks.js'
import { deleteMediaFile } from '#/data/cinema/media-file/delete-media-file.js'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import { lockMediaFileById } from '#/data/cinema/media-file/update-media-file.js'
import { listSubtitleObjectIdsByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import { releaseObjectsBestEffort } from '#/routers/cinema/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import { recordAudit, type AuditActor } from '#/services/audit/index.js'
import { releaseObject } from '#/services/quotas/index.js'

/**
 * Removes a media file from the shared library: releases its subtitle, audio, and video objects, then
 * deletes the row. The catalog entry, art, and watch progress stay. Used by the Portal's Delete
 * file and by eviction, so both remove files the same way. Returns false when no such file.
 * With an actor, the delete is audited as a manual one in the same transaction. Eviction
 * records its own row.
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

  const initialSubtitles = await listSubtitleObjectIdsByMediaFileId(
    ctx.db,
    mediaFileId,
  )
  const released = new Set<string>()
  // Release objects before deleting the row so a failed Gateway delete stays retryable.
  for (const subtitleObjectId of initialSubtitles) {
    await releaseObject(ctx, subtitleObjectId)
    released.add(subtitleObjectId)
  }
  const audioObjectIds = await listAudioTrackObjectIdsByMediaFileIds(ctx.db, [
    mediaFileId,
  ])
  const initialMediaObjects = [
    existing.file.objectId,
    ...(existing.file.hlsVideoObjectId ? [existing.file.hlsVideoObjectId] : []),
    ...audioObjectIds,
  ]
  for (const objectId of initialMediaObjects) {
    await releaseObject(ctx, objectId)
    released.add(objectId)
  }

  // Lock the media file row while deleting so any subtitle, HLS video, or audio added concurrently is caught.
  const deleted = await ctx.db.transaction(async (tx) => {
    const locked = await lockMediaFileById(tx, mediaFileId)
    if (!locked) {
      return null
    }
    const remainingSubtitles = await listSubtitleObjectIdsByMediaFileId(
      tx,
      mediaFileId,
    )
    // A concurrent update may have swapped objects since they were released above.
    const remainingAudio = await listAudioTrackObjectIdsByMediaFileIds(tx, [
      mediaFileId,
    ])
    const extra = [
      ...remainingSubtitles,
      locked.objectId,
      ...(locked.hlsVideoObjectId ? [locked.hlsVideoObjectId] : []),
      ...remainingAudio,
    ]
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
    return extra.filter((id) => !released.has(id))
  })

  if (deleted && deleted.length > 0) {
    await releaseObjectsBestEffort(ctx, deleted, {
      media_file_id: mediaFileId,
    })
  }
  return deleted !== null
}
