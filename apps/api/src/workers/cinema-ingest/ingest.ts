import { openAsBlob } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { createMediaFile } from '#/data/cinema/media-file/create-media-file.js'
import { createSubtitleTracks } from '#/data/cinema/subtitle-track/create-subtitle-track.js'
import type { NewSubtitleTrack } from '#/data/cinema/subtitle-track/types.js'
import type { ModuleContext } from '#/server/modules.js'
import { releaseObject, storeServerObject } from '#/services/quotas/index.js'

import { MP4_MIME_TYPE, VTT_MIME_TYPE } from './constants.js'
import {
  convertToMp4,
  isTextSubtitle,
  probeStreams,
  writeWebVtt,
} from './ffmpeg.js'
import type { VideoPlan } from './types.js'

type Deps = Pick<ModuleContext, 'db' | 'gateway'>

interface PreparedSubtitle {
  vttPath: string
  language: string | null
  label: string
  isDefault: boolean
  isForced: boolean
}

/**
 * Converts one video and its subtitles in workDir, uploads them with the service key, and
 * records an unmatched shared-library media file with its subtitle tracks. Nothing is recorded
 * unless every upload succeeds; objects already uploaded are released on failure.
 * Returns the new media file ID. Leaves the source files alone.
 */
export async function ingestVideo(
  ctx: Deps,
  video: VideoPlan,
  workDir: string,
  signal?: AbortSignal,
): Promise<string> {
  const stem = basename(video.path, extname(video.path))
  const streams = await probeStreams(video.path, signal)

  const mp4Path = join(workDir, `${stem}.mp4`)
  await convertToMp4(video.path, mp4Path, streams, signal)

  const subtitles: PreparedSubtitle[] = []
  for (const stream of streams.filter(isTextSubtitle)) {
    const vttPath = join(workDir, `${subtitles.length}.vtt`)
    await writeWebVtt(video.path, stream.index, vttPath, signal)
    subtitles.push({
      vttPath,
      language: stream.language,
      label: stream.title,
      isDefault: stream.isDefault,
      isForced: stream.isForced,
    })
  }
  for (const side of video.sidecars) {
    const vttPath = join(workDir, `${subtitles.length}.vtt`)
    await writeWebVtt(side.path, null, vttPath, signal)
    subtitles.push({
      vttPath,
      language: side.language,
      label: side.label,
      isDefault: false,
      isForced: side.isForced,
    })
  }

  const stored: string[] = []
  try {
    const mp4 = await storeServerObject(ctx, {
      app: 'cinema',
      bytes: await openAsBlob(mp4Path),
      filename: `${stem}.mp4`,
      mimeType: MP4_MIME_TYPE,
    })
    stored.push(mp4.objectId)

    const tracks: Omit<NewSubtitleTrack, 'mediaFileId'>[] = []
    for (const [position, sub] of subtitles.entries()) {
      const object = await storeServerObject(ctx, {
        app: 'cinema',
        bytes: await openAsBlob(sub.vttPath),
        filename: `${stem}.${position}.${sub.language ?? 'und'}.vtt`,
        mimeType: VTT_MIME_TYPE,
      })
      stored.push(object.objectId)
      tracks.push({
        objectId: object.objectId,
        language: sub.language,
        label: sub.label,
        isDefault: sub.isDefault,
        isForced: sub.isForced,
        position,
      })
    }

    return await ctx.db.transaction(async (tx) => {
      const file = await createMediaFile(tx, {
        objectId: mp4.objectId,
        filename: mp4.filename,
        container: 'mp4',
      })
      await createSubtitleTracks(
        tx,
        tracks.map((t) => ({ ...t, mediaFileId: file.id })),
      )
      return file.id
    })
  } catch (err) {
    for (const objectId of stored) {
      await releaseObject(ctx, objectId).catch(() => {})
    }
    throw err
  }
}
