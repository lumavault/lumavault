import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

import {
  PARTIAL_EXTENSIONS,
  SAMPLE_RE,
  SUBTITLE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './constants.js'
import type {
  IngestFile,
  IngestRelease,
  SidecarSubtitle,
  VideoPlan,
} from './types.js'

// Name tokens that describe a subtitle file rather than give its language.
const SUBTITLE_FLAG_TOKENS = new Set(['forced', 'sdh', 'cc', 'hi', 'default'])
const LANGUAGE_TOKEN_RE = /^[a-z]{2,3}(?:-[a-z]{2})?$/i

/**
 * Groups the ingest folder into releases. Each subfolder is one release. A loose video joins
 * the loose subtitle files named after it, and any other loose file is a release of its own.
 * Hidden entries are ignored so tool markers in the folder survive.
 */
export async function listReleases(root: string): Promise<IngestRelease[]> {
  const entries = (await readdir(root, { withFileTypes: true })).filter(
    (e) => !e.name.startsWith('.'),
  )
  const releases: IngestRelease[] = []
  const looseFiles: IngestFile[] = []

  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const files = await walk(path)
      releases.push({ paths: [path], files, videos: planVideos(files) })
    } else if (entry.isFile()) {
      looseFiles.push(await ingestFile(path))
    }
  }

  const claimed = new Set<string>()
  for (const video of looseFiles.filter((f) => isIngestableVideo(f.path))) {
    const subs = looseFiles.filter(
      (f) => isSubtitle(f.path) && belongsTo(f.path, video.path),
    )
    const files = [video, ...subs]
    files.forEach((f) => claimed.add(f.path))
    releases.push({
      paths: files.map((f) => f.path),
      files,
      videos: [
        {
          path: video.path,
          sidecars: subs.map((s) => sidecar(s.path, video.path)),
        },
      ],
    })
  }
  for (const file of looseFiles.filter((f) => !claimed.has(f.path))) {
    releases.push({ paths: [file.path], files: [file], videos: [] })
  }
  return releases
}

/** Whether no file in a release is a partial download or changed within settleMs. */
export function isSettled(
  release: IngestRelease,
  now: number,
  settleMs: number,
): boolean {
  return readyAt(release, settleMs) <= now
}

/**
 * When a release will have gone settleMs without changes, or Infinity while it still holds a
 * partial download.
 */
export function readyAt(release: IngestRelease, settleMs: number): number {
  let latest = 0
  for (const f of release.files) {
    if (PARTIAL_EXTENSIONS.has(extname(f.path).toLowerCase())) return Infinity
    latest = Math.max(latest, f.mtimeMs)
  }
  return latest + settleMs
}

export function isIngestableVideo(path: string): boolean {
  const name = basename(path, extname(path))
  return (
    VIDEO_EXTENSIONS.has(extname(path).toLowerCase()) &&
    !SAMPLE_RE.test(name) &&
    !SAMPLE_RE.test(basename(dirname(path)))
  )
}

/**
 * Reads language, forced flag, and a label from a subtitle file name, for example
 * Movie.2020.en.forced.srt next to Movie.2020.mkv, or Subs/2_English.srt.
 */
export function sidecar(path: string, videoPath: string): SidecarSubtitle {
  const subName = basename(path, extname(path))
  const stem = basename(videoPath, extname(videoPath))
  const rest = subName.startsWith(stem) ? subName.slice(stem.length) : subName
  const tokens = rest.split('.').filter(Boolean)

  let language: string | null = null
  let isForced = false
  const labelParts: string[] = []
  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (lower === 'forced') {
      isForced = true
    } else if (
      !language &&
      LANGUAGE_TOKEN_RE.test(token) &&
      !SUBTITLE_FLAG_TOKENS.has(lower)
    ) {
      language = lower
    } else {
      labelParts.push(token)
    }
  }
  return {
    path,
    language,
    label: labelParts.join(' ').replace(/^\d+_/, '').trim(),
    isForced,
  }
}

function planVideos(files: IngestFile[]): VideoPlan[] {
  const videos = files.filter((f) => isIngestableVideo(f.path))
  const subtitles = files.filter((f) => isSubtitle(f.path))
  return videos.map((video) => {
    // With one video in a release, every subtitle in it belongs to that video.
    const own =
      videos.length === 1
        ? subtitles
        : subtitles.filter((s) => belongsTo(s.path, video.path))
    return {
      path: video.path,
      sidecars: own.map((s) => sidecar(s.path, video.path)),
    }
  })
}

function isSubtitle(path: string): boolean {
  return SUBTITLE_EXTENSIONS.has(extname(path).toLowerCase())
}

function belongsTo(subtitlePath: string, videoPath: string): boolean {
  const stem = basename(videoPath, extname(videoPath))
  const name = basename(subtitlePath, extname(subtitlePath))
  return (
    dirname(subtitlePath) === dirname(videoPath) &&
    (name === stem || name.startsWith(`${stem}.`))
  )
}

async function walk(dir: string): Promise<IngestFile[]> {
  const files: IngestFile[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(path)))
    } else if (entry.isFile()) {
      files.push(await ingestFile(path))
    }
  }
  return files
}

// A file moved into the folder keeps its old mtime, but the move updates its ctime.
async function ingestFile(path: string): Promise<IngestFile> {
  const s = await stat(path)
  return { path, mtimeMs: Math.max(s.mtimeMs, s.ctimeMs) }
}
