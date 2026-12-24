// Remembers the audio languages a release turned out to lack.
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { clearQueuedSiblingCandidates } from '#/data/cinema/download-job/update-download-job.js'
import { recordReleaseMissingAudio } from '#/data/cinema/release-history/upsert-release-history.js'
import type { DbOrTx } from '#/db/index.js'

import { isTorrentCandidate, releaseHistoryTarget } from './fail-attempt.js'

/**
 * Remembers that a job's current release lacks the given audio languages, for its movie or its
 * whole season. With dropFromSiblings, it is also dropped from the queued re-downloads of other
 * episodes that wait for a missing language, so a mislabeled pack is not fetched for each one.
 */
export async function recordMissingAudio(
  tx: DbOrTx,
  job: DownloadJobRow,
  languages: string[],
  options: { dropFromSiblings: boolean },
): Promise<void> {
  const candidate = job.candidates?.[job.attempts]
  if (languages.length === 0 || !isTorrentCandidate(candidate)) {
    return
  }
  const target = releaseHistoryTarget(job, candidate.packScope ?? null)
  await recordReleaseMissingAudio(tx, {
    target,
    infoHash: candidate.infoHash,
    languages,
  })
  if (options.dropFromSiblings && target.kind === 'series') {
    // shortcut: also drops it from an episode that lacks a language the release does have. The
    // next daily search offers it to that episode again.
    await clearQueuedSiblingCandidates(tx, {
      tmdbSeriesId: target.tmdbSeriesId,
      seasonNumber: target.seasonNumber,
      failedInfoHashes: [candidate.infoHash],
      excludeJobId: job.id,
      redownloadReason: 'missing_audio',
    })
  }
}
