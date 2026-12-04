import { basename, extname, join } from 'node:path'

import {
  convertToMp4,
  extractAudioRendition,
  extractAudioTracks,
  extractVideoRendition,
  isTextSubtitle,
  probeMedia,
  writeWebVtt,
} from './ffmpeg.js'
import {
  archiveSubtitles,
  labelDuplicateSdhTracks,
  uploadPreparedSubtitles,
} from './subtitles.js'
import type {
  Library,
  PreparedSubtitle,
  VideoPlan,
  VideoStep,
} from './types.js'

export { archiveSubtitles }

export interface IngestVideoOptions {
  /** Empty scratch folder for the converted files. */
  workDir: string
  subtitleDir: string
  signal?: AbortSignal
  /** Percent is 0 to 100, or null for a step that cannot measure it. */
  onStep?: (step: VideoStep, percent: number | null) => void
  onSubtitleWarning?: (message: string) => void
}

/**
 * Converts one video and its subtitles, adds the MP4 to the shared library, and uploads the
 * WebVTT tracks directly (archiving only tracks that fail transiently or are interrupted by
 * abort). Returns the new media file ID. Leaves the source files alone.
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

  const convertedMedia = await probeMedia(mp4Path, signal)
  const audioTracks = extractAudioTracks(convertedMedia, media)
  let hlsVideoPath: string | undefined
  let hlsVideoFilename: string | undefined
  if (audioTracks.length >= 2) {
    hlsVideoFilename = `${stem}.video.mp4`
    hlsVideoPath = join(workDir, hlsVideoFilename)
    await extractVideoRendition(
      mp4Path,
      hlsVideoPath,
      convertedMedia.streams,
      signal,
    )
    for (const track of audioTracks) {
      const renditionFilename = `${stem}.audio.${track.streamIndex}.mp4`
      const renditionPath = join(workDir, renditionFilename)
      await extractAudioRendition(
        mp4Path,
        track.streamIndex,
        renditionPath,
        signal,
      )
      track.renditionPath = renditionPath
      track.renditionFilename = renditionFilename
    }
  }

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
    audioTracks,
    hlsVideoPath,
    hlsVideoFilename,
  })
  if (subtitles.length > 0) {
    await labelDuplicateSdhTracks(subtitles, (sub) => sub.vttPath)
    await uploadPreparedSubtitles(library, mediaFileId, subtitles, {
      subtitleDir: options.subtitleDir,
      signal,
      onProgress: (percent) => onStep('uploading-subtitles', percent),
      onWarning: options.onSubtitleWarning,
    })
  }
  return mediaFileId
}
