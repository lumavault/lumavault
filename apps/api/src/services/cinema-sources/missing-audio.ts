// What a job does once it has run out of candidates and some lacked its audio language.
import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import {
  AttemptFailedEventSchema,
  DownloadFailureKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import { FALLBACK_LANGUAGE } from '#/lib/addons/index.js'

import { missingAudioReason } from './constants.js'

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

export type MissingAudioPlan =
  | { kind: 'fall_back'; candidates: StoredCandidate[] }
  | { kind: 'unavailable'; error: string }

/**
 * The plan for a job that just used its last candidate, or null when no tried candidate was
 * dropped for missing audio. Fall back retries those candidates in their ranked order with the
 * audio check off; stop, or a job that already asked for English, ends with a reason that names
 * the missing language. currentKind is the failure being recorded now, not yet in the log.
 */
export async function missingAudioPlan(
  db: DbOrTx,
  job: DownloadJobRow,
  currentKind: DownloadFailureKind | undefined,
): Promise<MissingAudioPlan | null> {
  const language = job.audioLanguage ?? job.originalLanguage
  if (!job.audioCheck || !language) {
    return null
  }
  const candidates = await wrongAudioCandidates(db, job, currentKind)
  if (candidates.length === 0) {
    return null
  }
  if (
    job.whenAudioMissing === 'fall_back_to_english' &&
    language.toLowerCase() !== FALLBACK_LANGUAGE
  ) {
    return { kind: 'fall_back', candidates }
  }
  return {
    kind: 'unavailable',
    error: missingAudioReason(languageName(language)),
  }
}

// The tried candidates whose last counted failure was missing audio, in ranked order. A
// retryable failure does not use the attempt, so a later failure on the same candidate decides.
async function wrongAudioCandidates(
  db: DbOrTx,
  job: DownloadJobRow,
  currentKind: DownloadFailureKind | undefined,
): Promise<StoredCandidate[]> {
  const lastKind = new Map<number, DownloadFailureKind | undefined>()
  for (const { event } of await getDownloadJobEvents(db, job.id)) {
    if (event.kind !== 'attempt_failed') {
      continue
    }
    const failed = fromJson(
      AttemptFailedEventSchema,
      event.details as JsonValue,
      { ignoreUnknownFields: true },
    )
    if (failed.kind !== DownloadFailureKind.RETRYABLE) {
      lastKind.set(failed.candidateIndex, failed.kind)
    }
  }
  lastKind.set(job.attempts, currentKind)
  return (job.candidates ?? []).filter(
    (_, index) =>
      index <= job.attempts &&
      lastKind.get(index) === DownloadFailureKind.WRONG_AUDIO,
  )
}

// The English name of an ISO 639-1 code, or the code itself when it has none.
function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}
