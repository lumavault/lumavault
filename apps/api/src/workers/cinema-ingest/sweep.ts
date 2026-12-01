import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModuleContext } from '#/server/modules.js'

import { INGEST_WORK_DIR_PREFIX } from './constants.js'
import { ingestVideo } from './ingest.js'
import { isSettled, listReleases } from './scan.js'
import type { IngestSweepSummary } from './types.js'

export interface IngestSweepOptions {
  settleMs: number
  now: () => number
  /** Videos to skip this pass because they failed recently. */
  skipPaths: ReadonlySet<string>
  onVideoFailed: (path: string, err: unknown) => void
  log: (message: string) => void
  signal?: AbortSignal
}

/**
 * One pass over the ingest folder. Ingests every video in each settled release, deleting each
 * one with its sidecars once stored, then deletes the release when no video in it is left.
 * A release with no ingestable video is deleted outright.
 */
export async function runIngestSweep(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  ingestDir: string,
  options: IngestSweepOptions,
): Promise<IngestSweepSummary> {
  const summary: IngestSweepSummary = { ingested: 0, failed: 0, removed: 0 }
  const releases = await listReleases(ingestDir)

  for (const release of releases) {
    if (options.signal?.aborted) {
      break
    }
    if (!isSettled(release, options.now(), options.settleMs)) {
      continue
    }

    let pending = 0
    for (const video of release.videos) {
      if (options.signal?.aborted) {
        pending += 1
        continue
      }
      if (options.skipPaths.has(video.path)) {
        pending += 1
        continue
      }
      const workDir = await mkdtemp(join(tmpdir(), INGEST_WORK_DIR_PREFIX))
      try {
        const mediaFileId = await ingestVideo(
          ctx,
          video,
          workDir,
          options.signal,
        )
        summary.ingested += 1
        options.log(`ingested ${video.path} as media file ${mediaFileId}`)
        // Delete right away so a later failure in the same release never re-ingests it.
        await removePaths([video.path, ...video.sidecars.map((s) => s.path)])
      } catch (err) {
        pending += 1
        if (!options.signal?.aborted) {
          summary.failed += 1
          options.onVideoFailed(video.path, err)
        }
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    }

    if (pending === 0) {
      await removePaths(release.paths)
      summary.removed += 1
      if (release.videos.length === 0) {
        options.log(
          `removed ${release.paths.join(', ')} with nothing to ingest`,
        )
      }
    }
  }
  return summary
}

async function removePaths(paths: string[]): Promise<void> {
  for (const path of paths) {
    await rm(path, { recursive: true, force: true })
  }
}
