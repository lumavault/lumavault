// What a download job is after, in the words the Portal shows: its type, the quality it aims
// for, its audio language, and who asked for it.
import {
  QualityPreset,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  AUTOMATIC_JOB_LABELS,
  MODE_LABELS,
  QUALITY_PRESET_LABELS,
  REDOWNLOAD_REASON_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'

const languageNames = new Intl.DisplayNames(['en'], {
  type: 'language',
  fallback: 'code',
})

function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

/** Download or Play now for a viewer's request, else the name of the automatic job. */
export function requestTypeLabel(job: DownloadJob): string {
  return AUTOMATIC_JOB_LABELS[job.kind] || MODE_LABELS[job.mode]
}

/** The type, followed by why a re-download was queued when that is known. */
export function requestTypeDetail(job: DownloadJob): string {
  const reason = REDOWNLOAD_REASON_LABELS[job.redownloadReason]
  const type = requestTypeLabel(job)
  return reason ? `${type}, ${reason}` : type
}

/** The quality preset the job was ranked for. Empty until it is ranked. */
export function qualityTargetLabel(job: DownloadJob): string {
  return job.targetPreset === QualityPreset.QUALITY_PRESET_UNSPECIFIED
    ? ''
    : QUALITY_PRESET_LABELS[job.targetPreset]
}

/** True when the job was asked for in a language other than the title's original one. */
function asksForLanguage(job: DownloadJob): boolean {
  return job.audioLanguage !== '' || job.requestedAudioLanguage !== ''
}

/**
 * The audio language the job downloads in, noting the one first asked for when no release had
 * it and the job fell back.
 */
export function audioLabel(job: DownloadJob): string {
  const { audioLanguage, requestedAudioLanguage, originalLanguage } = job
  const language = audioLanguage || originalLanguage
  const name = language ? languageName(language) : 'Original language'
  if (requestedAudioLanguage && requestedAudioLanguage !== audioLanguage) {
    return `${name} (no ${languageName(requestedAudioLanguage)} release found)`
  }
  return !audioLanguage && originalLanguage ? `${name} (original)` : name
}

/** The quality target, the audio language when one was asked for, and who asked. */
export function requestDetailLine(job: DownloadJob): string {
  return [
    qualityTargetLabel(job),
    asksForLanguage(job) ? audioLabel(job) : '',
    job.requesterNames.join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** One line for a card: the type, then the detail line. */
export function requestSummary(job: DownloadJob): string {
  return [requestTypeLabel(job), requestDetailLine(job)]
    .filter(Boolean)
    .join(' · ')
}
