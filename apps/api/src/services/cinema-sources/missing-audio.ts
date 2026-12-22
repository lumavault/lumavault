// What a job does once it has run out of candidates and some lacked its audio language.
import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import {
  AttemptFailedEventSchema,
  DownloadFailureKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { FALLBACK_LANGUAGE } from '#/lib/addons/index.js'

import { missingAudioReason } from './constants.js'

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

export type MissingAudioPlan =
  | { kind: 'fall_back'; audioLanguage: string; audioCheck: boolean }
  | { kind: 'unavailable'; error: string }

/**
 * The plan for a job that just used its last candidate, or null when no tried candidate was
 * dropped for missing audio. A first download falls back to the original language, then to
 * English, which it also reaches when the original language's releases fail for other reasons.
 * Stop, an upgrade or re-download, or a job with no other language to try ends with a
 * reason that names the missing one. currentKind is the failure being recorded now, not yet in
 * the log.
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
  const fellBack =
    job.audioLanguage !== null &&
    job.audioLanguage !== job.requestedAudioLanguage
  if (!fellBack && !(await anyLackedAudio(db, job, currentKind))) {
    return null
  }
  const current = language.toLowerCase()
  const next = fallbackLanguage(current, job.originalLanguage)
  if (
    job.kind === 'request' &&
    job.whenAudioMissing === 'fall_back_to_english' &&
    next !== current
  ) {
    return {
      kind: 'fall_back',
      audioLanguage: next,
      // The last language takes the best release whatever its tracks turn out to be.
      audioCheck: current !== FALLBACK_LANGUAGE && next !== FALLBACK_LANGUAGE,
    }
  }
  return {
    kind: 'unavailable',
    error: missingAudioReason(languageName(language)),
  }
}

// The original language, or English once the original was the one missing or is unknown.
function fallbackLanguage(current: string, original: string | null): string {
  const lowered = original?.toLowerCase()
  return lowered && lowered !== current ? lowered : FALLBACK_LANGUAGE
}

// Whether any tried candidate's last counted failure was missing audio. A retryable failure
// does not use the attempt, so a later failure on the same candidate decides.
async function anyLackedAudio(
  db: DbOrTx,
  job: DownloadJobRow,
  currentKind: DownloadFailureKind | undefined,
): Promise<boolean> {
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
  // A job ranked again starts over at index 0, leaving older failures at later indexes.
  return [...lastKind].some(
    ([index, kind]) =>
      index <= job.attempts && kind === DownloadFailureKind.WRONG_AUDIO,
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
