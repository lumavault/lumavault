import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { SUBTITLE_MANIFEST_NAME } from './constants.js'
import {
  convertToMp4,
  isTextSubtitle,
  probeMedia,
  writeWebVtt,
} from './ffmpeg.js'
import type {
  Library,
  PreparedSubtitle,
  VideoPlan,
  VideoStep,
} from './types.js'

export interface IngestVideoOptions {
  /** Empty scratch folder for the converted files. */
  workDir: string
  subtitleDir: string
  signal?: AbortSignal
  /** Percent is 0 to 100, or null for a step that cannot measure it. */
  onStep?: (step: VideoStep, percent: number | null) => void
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
  const onStep = options.onStep ?? (() => {})
  const stem = basename(video.path, extname(video.path))
  onStep('probing', null)
  const media = await probeMedia(video.path, signal)

  const mp4Path = join(workDir, `${stem}.mp4`)
  onStep('converting', media.durationSeconds ? 0 : null)
  await convertToMp4(video.path, mp4Path, media, {
    signal,
    onPercent: (percent) => onStep('converting', percent),
  })

  const subtitles: PreparedSubtitle[] = []
  const textStreams = media.streams.filter(isTextSubtitle)
  if (textStreams.length + video.sidecars.length > 0) {
    onStep('subtitles', null)
  }
  for (const stream of textStreams) {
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

  const mediaFileId = await library.addVideo(mp4Path, `${stem}.mp4`, {
    signal,
    onProgress: onStep,
  })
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
