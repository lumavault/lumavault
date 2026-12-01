import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { INGEST_WORK_DIR_PREFIX } from './constants.js'
import { ingestVideo } from './ingest.js'
import { listReleases, readyAt } from './scan.js'
import type {
  IngestEvent,
  IngestRelease,
  IngestSweepSummary,
  Library,
  ScannedRelease,
} from './types.js'

export interface IngestSweepOptions {
  subtitleDir: string
  settleMs: number
  now: () => number
  /** Videos that failed recently, with when they may be tried again. */
  retryAt: ReadonlyMap<string, number>
  /** Called when a video fails. Returns when to try it again. */
  onVideoFailed: (path: string, err: unknown) => number
  onEvent: (event: IngestEvent) => void
  signal?: AbortSignal
}

/**
 * One pass over the ingest folder. Ingests every video in each settled release, deleting each
 * one with its sidecars once stored, then deletes the release when no video in it is left.
 * A release with no ingestable video is deleted outright.
 */
export async function runIngestSweep(
  library: Library,
  ingestDir: string,
  options: IngestSweepOptions,
): Promise<IngestSweepSummary> {
  const { onEvent, signal } = options
  const summary: IngestSweepSummary = { ingested: 0, failed: 0, removed: 0 }
  const releases = await listReleases(ingestDir)
  onEvent({
    type: 'scan',
    at: options.now(),
    releases: releases.map((r) => scanned(r, options)),
  })

  for (const release of releases) {
    if (signal?.aborted) {
      break
    }
    if (readyAt(release, options.settleMs) > options.now()) {
      continue
    }

    let pending = 0
    for (const video of release.videos) {
      if (signal?.aborted || options.retryAt.has(video.path)) {
        pending += 1
        continue
      }
      const workDir = await mkdtemp(join(tmpdir(), INGEST_WORK_DIR_PREFIX))
      try {
        const mediaFileId = await ingestVideo(library, video, {
          workDir,
          subtitleDir: options.subtitleDir,
          signal,
          onStep: (step, percent) =>
            onEvent({ type: 'step', video: video.path, step, percent }),
        })
        summary.ingested += 1
        onEvent({ type: 'ingested', video: video.path, mediaFileId })
        // Delete right away so a later failure in the same release never re-ingests it.
        await removePaths([video.path, ...video.sidecars.map((s) => s.path)])
      } catch (err) {
        pending += 1
        if (!signal?.aborted) {
          summary.failed += 1
          const retryAt = options.onVideoFailed(video.path, err)
          onEvent({
            type: 'failed',
            video: video.path,
            message: err instanceof Error ? err.message : String(err),
            retryAt,
          })
        }
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    }

    if (pending === 0) {
      await removePaths(release.paths)
      summary.removed += 1
      onEvent({
        type: 'removed',
        release: releaseName(release),
        hadVideos: release.videos.length > 0,
      })
    }
  }
  return summary
}

function scanned(
  release: IngestRelease,
  options: Pick<IngestSweepOptions, 'settleMs' | 'retryAt'>,
): ScannedRelease {
  return {
    name: releaseName(release),
    readyAt: readyAt(release, options.settleMs),
    videos: release.videos.map((v) => ({
      path: v.path,
      name: basename(v.path),
      retryAt: options.retryAt.get(v.path) ?? null,
    })),
  }
}

function releaseName(release: IngestRelease): string {
  return basename(release.paths[0] ?? '')
}

async function removePaths(paths: string[]): Promise<void> {
  for (const path of paths) {
    await rm(path, { recursive: true, force: true })
  }
}
