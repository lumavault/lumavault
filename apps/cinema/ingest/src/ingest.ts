import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { SUBTITLE_MANIFEST_NAME } from './constants.js'
import {
  convertToMp4,
  isTextSubtitle,
  probeStreams,
  writeWebVtt,
} from './ffmpeg.js'
import type { Library, PreparedSubtitle, VideoPlan } from './types.js'

export interface IngestVideoOptions {
  /** Empty scratch folder for the converted files. */
  workDir: string
  subtitleDir: string
  signal?: AbortSignal
}

/**
 * Converts one video and its subtitles, adds the MP4 to the shared library, and archives the
 * subtitles under the new media file ID. Returns that ID. Leaves the source files alone.
 */
export async function ingestVideo(
  library: Library,
  video: VideoPlan,
  options: IngestVideoOptions,
): Promise<string> {
  const { workDir, signal } = options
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

  const mediaFileId = await library.addVideo(mp4Path, `${stem}.mp4`, signal)
  if (subtitles.length > 0) {
    await archiveSubtitles(options.subtitleDir, mediaFileId, subtitles)
  }
  return mediaFileId
}

/**
 * Writes subtitleDir/mediaFileId/N.lang.vtt for each track, plus a manifest with each track's
 * language, label, and flags in track order.
 */
export async function archiveSubtitles(
  subtitleDir: string,
  mediaFileId: string,
  subtitles: PreparedSubtitle[],
): Promise<void> {
  const dir = join(subtitleDir, mediaFileId)
  await mkdir(dir, { recursive: true })
  const tracks = []
  for (const [position, sub] of subtitles.entries()) {
    const file = `${position}.${sub.language ?? 'und'}.vtt`
    await copyFile(sub.vttPath, join(dir, file))
    tracks.push({
      file,
      language: sub.language,
      label: sub.label,
      isDefault: sub.isDefault,
      isForced: sub.isForced,
    })
  }
  await writeFile(
    join(dir, SUBTITLE_MANIFEST_NAME),
    `${JSON.stringify({ mediaFileId, tracks }, null, 2)}\n`,
  )
}
