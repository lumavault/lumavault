import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { Code, ConnectError } from '@connectrpc/connect'

import { SUBTITLE_MANIFEST_NAME } from './constants.js'
import type { Library, PreparedSubtitle } from './types.js'

const CANONICAL_BCP47_RE =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/

// Minimum SDH sound-description count and multiplier over the cleanest peer track to auto-label SDH.
const SDH_MIN_ANNOTATIONS = 10
const SDH_MIN_RATIO = 5

const languageNames = new Intl.DisplayNames(['en'], {
  type: 'language',
  fallback: 'none',
})

export interface ArchivedTrackEntry {
  file: string
  language: string | null
  label: string
  isDefault: boolean
  isForced: boolean
}

export interface SubtitleManifest {
  mediaFileId: string
  tracks: ArchivedTrackEntry[]
}

/**
 * Normalizes a container or sidecar language tag to canonical BCP-47, returning null for empty,
 * und, or unrecognized tags so unusual metadata never causes AddSubtitleTrack to drop a track.
 */
export function sanitizeSubtitleLanguage(raw: string | null): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return null
  }
  const hyphenated = trimmed.replace(/_/g, '-')
  if (hyphenated.toLowerCase() === 'und') {
    return null
  }
  let canonical: string | undefined
  try {
    canonical = Intl.getCanonicalLocales(hyphenated)[0]
  } catch {
    return null
  }
  if (!canonical || !CANONICAL_BCP47_RE.test(canonical)) {
    return null
  }
  const primary = canonical.split('-')[0]
  if (!primary || primary === 'und' || !languageNames.of(primary)) {
    return null
  }
  return canonical
}

/**
 * True when an error means a local subtitle file or its contents can never succeed on retry
 * (such as InvalidArgument from the API or a missing or empty file on disk).
 */
export function isPermanentSubtitleError(err: unknown): boolean {
  if (err instanceof ConnectError && err.code === Code.InvalidArgument) {
    return true
  }
  const errno = (err as NodeJS.ErrnoException | null)?.code
  return errno === 'ENOENT'
}

function countSdhAnnotations(vtt: string): number {
  const withoutTimings = vtt.replace(/^.*-->.*$/gm, '')
  const brackets = (withoutTimings.match(/\[[^\]]{2,60}\]/g) ?? []).length
  const parens = (withoutTimings.match(/\([A-Za-z][^)]{2,60}\)/g) ?? []).length
  return brackets + parens
}

/**
 * When a video has multiple untitled non-forced tracks in the same language, inspects their
 * WebVTT files and labels tracks with far more sound-description cues as SDH.
 */
export async function labelDuplicateSdhTracks<
  T extends { language: string | null; label: string; isForced: boolean },
>(tracks: T[], vttPathOf: (track: T) => string): Promise<void> {
  const groups = new Map<string, T[]>()
  for (const track of tracks) {
    if (track.isForced || track.label.trim() !== '') {
      continue
    }
    const language = sanitizeSubtitleLanguage(track.language)
    if (!language) {
      continue
    }
    const list = groups.get(language) ?? []
    list.push(track)
    groups.set(language, list)
  }

  for (const group of groups.values()) {
    if (group.length < 2) {
      continue
    }
    const scored: { track: T; annotations: number }[] = []
    let readable = true
    for (const track of group) {
      try {
        const text = await readFile(vttPathOf(track), 'utf8')
        scored.push({ track, annotations: countSdhAnnotations(text) })
      } catch {
        readable = false
        break
      }
    }
    if (!readable || scored.length < 2) {
      continue
    }
    const minAnnotations = Math.min(...scored.map((s) => s.annotations))
    for (const { track, annotations } of scored) {
      if (
        annotations >= SDH_MIN_ANNOTATIONS &&
        annotations >= Math.max(1, minAnnotations) * SDH_MIN_RATIO
      ) {
        track.label = 'SDH'
      }
    }
  }
}

/**
 * Writes subtitleDir/mediaFileId/N.lang.vtt for each track, plus tracks.json with each track's
 * language, label, and flags in track order.
 */
export async function archiveSubtitles(
  subtitleDir: string,
  mediaFileId: string,
  subtitles: PreparedSubtitle[],
): Promise<void> {
  if (subtitles.length === 0) {
    return
  }
  const dir = join(subtitleDir, mediaFileId)
  await mkdir(dir, { recursive: true })
  const tracks: ArchivedTrackEntry[] = []
  for (const [position, sub] of subtitles.entries()) {
    const language = sanitizeSubtitleLanguage(sub.language)
    const file = `${position}.${language ?? 'und'}.vtt`
    await copyFile(sub.vttPath, join(dir, file))
    tracks.push({
      file,
      language,
      label: sub.label,
      isDefault: sub.isDefault,
      isForced: sub.isForced,
    })
  }
  await writeManifest(dir, { mediaFileId, tracks })
}

export interface UploadPreparedOptions {
  subtitleDir: string
  signal?: AbortSignal
  onProgress?: (percent: number) => void
  onWarning?: (message: string) => void
}

/**
 * Uploads every prepared WebVTT track right after AddMediaFile succeeds. Permanently invalid
 * tracks are dropped and logged; transiently failed tracks and any remaining tracks on abort
 * are archived under subtitleDir so the video never has to be re-uploaded.
 */
export async function uploadPreparedSubtitles(
  library: Library,
  mediaFileId: string,
  subtitles: PreparedSubtitle[],
  options: UploadPreparedOptions,
): Promise<void> {
  if (subtitles.length === 0) {
    return
  }
  const remaining: PreparedSubtitle[] = []
  let handled = 0
  options.onProgress?.(0)

  for (let i = 0; i < subtitles.length; i += 1) {
    const sub = subtitles[i]!
    if (options.signal?.aborted) {
      remaining.push(...subtitles.slice(i))
      break
    }
    const language = sanitizeSubtitleLanguage(sub.language)
    const filename = `${i}.${language ?? 'und'}.vtt`
    try {
      await library.addSubtitle(
        {
          mediaFileId,
          vttPath: sub.vttPath,
          filename,
          language,
          label: sub.label,
          isDefault: sub.isDefault,
          isForced: sub.isForced,
        },
        { signal: options.signal },
      )
    } catch (err) {
      if (options.signal?.aborted) {
        remaining.push(...subtitles.slice(i))
        break
      }
      const detail = err instanceof Error ? err.message : String(err)
      if (isPermanentSubtitleError(err)) {
        options.onWarning?.(
          `dropped invalid subtitle ${filename} for ${mediaFileId}: ${detail}`,
        )
      } else {
        options.onWarning?.(
          `deferred subtitle ${filename} for ${mediaFileId}: ${detail}`,
        )
        remaining.push(sub)
      }
    }
    handled += 1
    options.onProgress?.((handled / subtitles.length) * 100)
  }

  // Archive without the abort signal so stopping mid-upload never drops remaining tracks.
  if (remaining.length > 0) {
    await archiveSubtitles(options.subtitleDir, mediaFileId, remaining)
  }
}

export interface DrainArchiveOptions {
  retryAt: ReadonlyMap<string, number>
  skipMediaFileIds?: ReadonlySet<string>
  now: () => number
  onArchiveFailed: (mediaFileId: string, err: unknown) => number
  onImported?: (mediaFileId: string, count: number) => void
  onWarning?: (message: string) => void
  signal?: AbortSignal
}

/**
 * Uploads any archived subtitle folders under subtitleDir. Checks ListSubtitleTracks first to
 * remove stale folders whose media file is gone, rewrites tracks.json as each track succeeds
 * so retries never duplicate tracks, drops permanently invalid tracks, and backs off on errors.
 */
export async function drainArchivedSubtitles(
  library: Library,
  subtitleDir: string,
  options: DrainArchiveOptions,
): Promise<void> {
  let entries
  try {
    entries = await readdir(subtitleDir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw err
  }

  for (const entry of entries) {
    if (options.signal?.aborted) {
      break
    }
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue
    }
    const mediaFileId = entry.name
    if (options.skipMediaFileIds?.has(mediaFileId)) {
      continue
    }
    const blockedUntil = options.retryAt.get(mediaFileId)
    if (blockedUntil !== undefined && blockedUntil > options.now()) {
      continue
    }

    const dir = join(subtitleDir, mediaFileId)
    const manifest = await readManifest(dir, options.onWarning)
    if (!manifest) {
      continue
    }
    if (manifest.tracks.length === 0) {
      await rm(dir, { recursive: true, force: true })
      continue
    }

    let exists: boolean
    try {
      exists = await library.hasMediaFile(mediaFileId, options.signal)
    } catch (err) {
      if (options.signal?.aborted) {
        break
      }
      options.onArchiveFailed(mediaFileId, err)
      options.onWarning?.(
        `could not check media file ${mediaFileId} for archived subtitles: ${errorMessage(err)}`,
      )
      continue
    }
    if (!exists) {
      await rm(dir, { recursive: true, force: true })
      options.onWarning?.(
        `removed archived subtitles for deleted media file ${mediaFileId}`,
      )
      continue
    }

    await labelDuplicateSdhTracks(manifest.tracks, (track) =>
      join(dir, track.file),
    )

    const remaining: ArchivedTrackEntry[] = []
    let uploaded = 0
    let transientError: unknown = null

    for (let i = 0; i < manifest.tracks.length; i += 1) {
      const track = manifest.tracks[i]!
      if (options.signal?.aborted) {
        remaining.push(...manifest.tracks.slice(i))
        break
      }
      const vttPath = join(dir, track.file)
      const language = sanitizeSubtitleLanguage(track.language)
      try {
        await library.addSubtitle(
          {
            mediaFileId,
            vttPath,
            filename: track.file.toLowerCase().endsWith('.vtt')
              ? track.file
              : `${track.file}.vtt`,
            language,
            label: track.label,
            isDefault: track.isDefault,
            isForced: track.isForced,
          },
          { signal: options.signal },
        )
        uploaded += 1
        await rm(vttPath, { force: true })
        await writeManifest(dir, {
          mediaFileId,
          tracks: [...remaining, ...manifest.tracks.slice(i + 1)],
        })
      } catch (err) {
        if (options.signal?.aborted) {
          remaining.push(...manifest.tracks.slice(i))
          break
        }
        if (isPermanentSubtitleError(err)) {
          options.onWarning?.(
            `dropped invalid archived subtitle ${track.file} for ${mediaFileId}: ${errorMessage(err)}`,
          )
          await rm(vttPath, { force: true })
          await writeManifest(dir, {
            mediaFileId,
            tracks: [...remaining, ...manifest.tracks.slice(i + 1)],
          })
        } else {
          transientError ??= err
          remaining.push(track)
          options.onWarning?.(
            `could not upload archived subtitle ${track.file} for ${mediaFileId}: ${errorMessage(err)}`,
          )
        }
      }
    }

    if (uploaded > 0) {
      options.onImported?.(mediaFileId, uploaded)
    }

    if (remaining.length === 0) {
      await rm(dir, { recursive: true, force: true })
    } else {
      await writeManifest(dir, { mediaFileId, tracks: remaining })
      if (transientError !== null && !options.signal?.aborted) {
        options.onArchiveFailed(mediaFileId, transientError)
      }
    }
  }
}

async function readManifest(
  dir: string,
  onWarning?: (message: string) => void,
): Promise<SubtitleManifest | null> {
  const manifestPath = join(dir, SUBTITLE_MANIFEST_NAME)
  try {
    const raw = await readFile(manifestPath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<SubtitleManifest>
    if (!parsed || !Array.isArray(parsed.tracks)) {
      onWarning?.(`skipped malformed subtitle manifest ${manifestPath}`)
      return null
    }
    return {
      mediaFileId:
        typeof parsed.mediaFileId === 'string' ? parsed.mediaFileId : '',
      tracks: parsed.tracks,
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    onWarning?.(
      `skipped unreadable subtitle manifest ${manifestPath}: ${errorMessage(err)}`,
    )
    return null
  }
}

async function writeManifest(
  dir: string,
  manifest: SubtitleManifest,
): Promise<void> {
  await writeFile(
    join(dir, SUBTITLE_MANIFEST_NAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
