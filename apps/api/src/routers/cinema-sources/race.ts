// Play now and Wait for quality races: a claim hands out up to three candidates at once, and the downloader reports
// the fastest. Losers are not failed attempts.
import { Code, ConnectError } from '@connectrpc/connect'
import { getLeasedDownloadJobForUpdate } from '#/data/cinema/download-job/get-download-job-by-id.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobLease,
  DownloadJobRow,
} from '#/data/cinema/download-job/types.js'
import { updateLeasedDownloadJob } from '#/data/cinema/download-job/update-download-job.js'
import type { Db } from '#/db/index.js'

import { RACE_CANDIDATE_COUNT } from './constants.js'
import {
  downloadTaskToWire,
  nextCandidate,
  raceCandidates,
  raceTaskToWire,
  staleLeaseError,
} from './convert.js'

function notRacingError(): ConnectError {
  return new ConnectError(
    'job is not racing candidates',
    Code.FailedPrecondition,
  )
}

// A Play now or Wait for quality job with no winner yet races its untried candidates; any other
// job gets its next one.
export function claimedTask(row: DownloadJobRow) {
  if (isRelayMode(row.mode) && row.raceWinner === null) {
    const race = raceCandidates(row, RACE_CANDIDATE_COUNT)
    return race.length > 0 ? raceTaskToWire(row, race) : null
  }
  const candidate = nextCandidate(row)
  return candidate ? downloadTaskToWire(row, candidate) : null
}

/**
 * Records a racing job's race winner and moves it to the front of the untried candidates, so
 * a later failure moves on to the next best one. A retry with the same winner just renews.
 */
export async function recordRaceWinner(
  db: Db,
  lease: DownloadJobLease,
  candidateIndex: number,
  leaseExpiresAt: Date,
): Promise<DownloadJobRow> {
  return db.transaction(async (tx) => {
    const job = await getLeasedDownloadJobForUpdate(tx, lease)
    if (!job) {
      throw staleLeaseError()
    }
    if (!isRelayMode(job.mode)) {
      throw notRacingError()
    }
    if (job.raceWinner !== null) {
      if (job.raceWinner !== candidateIndex) {
        throw notRacingError()
      }
      return (await updateLeasedDownloadJob(tx, lease, {
        leaseExpiresAt,
      }))!
    }
    const raced = raceCandidates(job, RACE_CANDIDATE_COUNT)
    if (!raced.some((r) => r.index === candidateIndex)) {
      throw new ConnectError(
        'candidate_index is not one of the raced candidates',
        Code.InvalidArgument,
      )
    }
    const candidates = [...job.candidates!]
    const [winner] = candidates.splice(candidateIndex, 1)
    candidates.splice(job.attempts, 0, winner!)
    return (await updateLeasedDownloadJob(tx, lease, {
      candidates,
      raceWinner: candidateIndex,
      leaseExpiresAt,
    }))!
  })
}
