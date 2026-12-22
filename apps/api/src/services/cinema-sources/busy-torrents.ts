// At most one ordinary download runs per torrent. A torrent library spreads its requests over every
// wanted file, so several episodes of one season pack would fill together, finish late, and
// hold every download slot meanwhile.
import { getFetchingDownloadJobs } from '#/data/cinema/download-job/get-fetching-download-jobs.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { RACE_CANDIDATE_COUNT } from '#/routers/cinema-sources/constants.js'

/**
 * Lowercase info hashes of the torrents running jobs are downloading from, including every one
 * a Play now race is trying. Leaves out exceptJobId, for a job choosing its own next torrent.
 */
export async function getBusyTorrents(
  db: DbOrTx,
  exceptJobId?: string,
): Promise<string[]> {
  const jobs = await getFetchingDownloadJobs(db)
  return jobs
    .filter((job) => job.id !== exceptJobId)
    .flatMap((job) => {
      const racing = isRelayMode(job.mode) && job.raceWinner === null
      const count = racing ? RACE_CANDIDATE_COUNT : 1
      return (job.candidates ?? []).slice(job.attempts, job.attempts + count)
    })
    .flatMap((candidate) => candidate.infoHash?.toLowerCase() ?? [])
}

/**
 * True when a job must wait for another job's torrent. Play now never waits, since its viewer
 * does, and the downloader pauses other downloads for it. The claim query applies the same rule.
 */
export function waitsForTorrent(
  job: DownloadJobRow,
  busyTorrents: string[],
): boolean {
  const infoHash = job.candidates?.[job.attempts]?.infoHash
  return (
    !isRelayMode(job.mode) &&
    infoHash !== undefined &&
    busyTorrents.includes(infoHash.toLowerCase())
  )
}
