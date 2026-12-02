import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'

import { BACKFILL_WORK_DIR_PREFIX } from './constants.js'
import {
  extractAudioRendition,
  extractAudioTracks,
  extractVideoRendition,
  probeMedia,
} from './ffmpeg.js'
import type {
  BackfillAudioSummary,
  Library,
  PreparedAudioTrack,
} from './types.js'

export interface BackfillAudioArgs {
  filter?: string
  limit?: number
  dryRun: boolean
  force: boolean
}

export interface BackfillAudioOptions {
  filter?: string
  limit?: number
  dryRun?: boolean
  force?: boolean
  workDir?: string
  signal?: AbortSignal
  log?: (line: string) => void
  fetch?: typeof globalThis.fetch
}

/** Parses CLI flags for the backfill-audio subcommand. */
export function parseBackfillArgs(argv: readonly string[]): BackfillAudioArgs {
  let filter: string | undefined
  let limit: number | undefined
  let dryRun = false
  let force = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--') {
      continue
    }
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--force') {
      force = true
      continue
    }
    if (arg === '--filter' || arg.startsWith('--filter=')) {
      const value =
        arg === '--filter' ? argv[++i] : arg.slice('--filter='.length)
      if (!value) {
        throw new Error('--filter requires a non-empty substring')
      }
      filter = value
      continue
    }
    if (arg === '--limit' || arg.startsWith('--limit=')) {
      const raw = arg === '--limit' ? argv[++i] : arg.slice('--limit='.length)
      if (!raw || !/^\d+$/.test(raw) || Number(raw) <= 0) {
        throw new Error('--limit must be a positive integer')
      }
      limit = Number(raw)
      continue
    }
    throw new Error(
      `unknown argument: ${arg}\nusage: backfill-audio [--filter <substr>] [--limit <n>] [--dry-run] [--force]`,
    )
  }

  return { filter, limit, dryRun, force }
}

/** Streams an HTTP response body straight to disk without buffering the file in memory. */
export async function downloadToFile(
  url: string,
  dest: string,
  options: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {},
): Promise<void> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const res = await fetchImpl(url, { signal: options.signal })
  if (!res.ok) {
    throw new Error(`failed to download stream: HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('download stream returned an empty body')
  }
  const readable = Readable.fromWeb(
    res.body as unknown as NodeWebReadableStream<Uint8Array>,
  )
  await pipeline(readable, createWriteStream(dest), { signal: options.signal })
}

function describeTracks(tracks: readonly PreparedAudioTrack[]): string {
  return tracks.map((t) => t.language || t.label || 'und').join(', ')
}

/**
 * Scans existing Cinema library files for missing audio track rows or demuxed HLS video
 * renditions, recording single-audio files directly from an HTTP range probe and extracting
 * standalone video-only and audio-only fMP4 renditions for multi-audio files in place.
 */
export async function runBackfillAudio(
  library: Library,
  options: BackfillAudioOptions = {},
): Promise<BackfillAudioSummary> {
  const { signal } = options
  const dryRun = options.dryRun ?? false
  const force = options.force ?? false
  const log = options.log ?? ((line: string) => console.log(line))
  const baseWorkDir = options.workDir ?? tmpdir()

  let files = await library.listMediaFiles({ signal })
  if (options.filter) {
    const needle = options.filter.toLowerCase()
    files = files.filter((file) =>
      file.filename.toLowerCase().includes(needle),
    )
  }
  if (options.limit !== undefined) {
    files = files.slice(0, options.limit)
  }

  const summary: BackfillAudioSummary = {
    scanned: 0,
    skipped: 0,
    recordedSingle: 0,
    remuxedMulti: 0,
    failed: 0,
  }

  for (let i = 0; i < files.length; i += 1) {
    if (signal?.aborted) {
      break
    }
    const file = files[i]!
    const prefix = `[${i + 1}/${files.length}] ${file.filename}`
    summary.scanned += 1

    const fileWorkDir = await mkdtemp(
      join(baseWorkDir, BACKFILL_WORK_DIR_PREFIX),
    )
    try {
      const stream = await library.getMediaFileStream(file.id, signal)
      if (
        !force &&
        stream.audioTracks.length > 0 &&
        (stream.audioTracks.length < 2 || stream.hasHlsVideo)
      ) {
        const count = stream.audioTracks.length
        log(
          `${prefix} — skipped (already has ${count} ${count === 1 ? 'audio track' : 'audio tracks'})`,
        )
        summary.skipped += 1
        continue
      }

      const probed = await probeMedia(stream.url, signal)
      const probedTracks = extractAudioTracks(probed)
      if (probedTracks.length === 0) {
        log(`${prefix} — skipped (no audio streams)`)
        summary.skipped += 1
        continue
      }

      if (probedTracks.length === 1) {
        if (dryRun) {
          log(
            `${prefix} — would record 1 audio track (${describeTracks(probedTracks)})`,
          )
        } else {
          await library.updateMediaFileAudio(
            { mediaFileId: file.id, audioTracks: probedTracks },
            { signal },
          )
          log(
            `${prefix} — recorded 1 audio track (${describeTracks(probedTracks)})`,
          )
        }
        summary.recordedSingle += 1
        continue
      }

      if (dryRun) {
        log(
          `${prefix} — would remux ${probedTracks.length} audio tracks (${describeTracks(probedTracks)})`,
        )
        summary.remuxedMulti += 1
        continue
      }

      const ext = extname(file.filename) || '.mp4'
      const downloadedPath = join(fileWorkDir, `source${ext}`)
      await downloadToFile(stream.url, downloadedPath, {
        signal,
        fetch: options.fetch,
      })

      const stem = basename(file.filename, extname(file.filename))
      const hlsVideoPath = join(fileWorkDir, 'video.mp4')
      await extractVideoRendition(
        downloadedPath,
        hlsVideoPath,
        probed.streams,
        signal,
      )

      for (const track of probedTracks) {
        const renditionPath = join(fileWorkDir, `audio.${track.streamIndex}.mp4`)
        await extractAudioRendition(
          downloadedPath,
          track.streamIndex,
          renditionPath,
          signal,
        )
        track.renditionPath = renditionPath
        track.renditionFilename = `${stem}.audio.${track.streamIndex}.mp4`
      }

      await library.updateMediaFileAudio(
        {
          mediaFileId: file.id,
          hlsVideoPath,
          hlsVideoFilename: `${stem}.video.mp4`,
          audioTracks: probedTracks,
        },
        { signal },
      )
      summary.remuxedMulti += 1
      log(
        `${prefix} — backfilled ${probedTracks.length} audio tracks (${describeTracks(probedTracks)})`,
      )
    } catch (err) {
      if (signal?.aborted) {
        break
      }
      summary.failed += 1
      const message = err instanceof Error ? err.message : String(err)
      log(`${prefix} — failed: ${message}`)
    } finally {
      await rm(fileWorkDir, { recursive: true, force: true })
    }
  }

  log(
    `Summary: scanned=${summary.scanned} skipped=${summary.skipped} recordedSingle=${summary.recordedSingle} remuxedMulti=${summary.remuxedMulti} failed=${summary.failed}`,
  )
  return summary
}
