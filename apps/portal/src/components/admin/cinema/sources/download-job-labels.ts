// Words the Portal uses for download job steps, modes, and ranking verdicts.
import {
  CandidateDropReason,
  CandidateOutcome,
  CopyKind,
  CopyQueueStep,
  DownloadJobKind,
  DownloadStep,
  FileChoiceReason,
  QualityPreset,
  RedownloadReason,
  RequestMode,
  RequestPriority,
  SavingPhase,
  type CandidateVerdict,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { OfferRef } from '#/components/admin/cinema/sources/download-job-history'

export const STEP_LABELS: Record<DownloadStep, string> = {
  [DownloadStep.UNSPECIFIED]: 'No step reported',
  [DownloadStep.CONNECTING]: 'Connecting',
  [DownloadStep.DOWNLOADING]: 'Downloading',
  [DownloadStep.PREPARING_PLAYBACK]: 'Preparing playback',
  [DownloadStep.CONVERTING]: 'Converting',
  [DownloadStep.SAVING]: 'Saving',
  [DownloadStep.WAITING_FOR_DISK]: 'Waiting for disk space',
  [DownloadStep.COPYING]: 'Making quality copies',
  [DownloadStep.WAITING_FOR_COPIES]: 'Waiting to make copies',
  [DownloadStep.WAITING_FOR_CONVERSION]: 'Waiting for a conversion slot',
  [DownloadStep.CONVERTING_AUDIO]: 'Converting audio',
  [DownloadStep.EXTRACTING_SUBTITLES]: 'Extracting subtitles',
}

export const COPY_KIND_LABELS: Record<CopyKind, string> = {
  [CopyKind.UNSPECIFIED]: 'Unknown',
  [CopyKind.H264_1080P]: '1080p',
  [CopyKind.H264_720P]: '720p',
  [CopyKind.H264_480P]: '480p',
  [CopyKind.HEVC_4K]: '4K HEVC',
  [CopyKind.HEVC_1080P]: '1080p HEVC',
  [CopyKind.HEVC_720P]: '720p HEVC',
}

export const COPY_QUEUE_STEP_LABELS: Record<CopyQueueStep, string> = {
  [CopyQueueStep.UNSPECIFIED]: STEP_LABELS[DownloadStep.COPYING],
  [CopyQueueStep.WAITING]: 'Waiting',
  [CopyQueueStep.ENCODING]: 'Making copies',
  [CopyQueueStep.SAVING]: 'Saving',
}

export const SAVING_PHASE_LABELS: Record<SavingPhase, string> = {
  [SavingPhase.UNSPECIFIED]: 'Saving',
  [SavingPhase.HASHING]: 'Hashing',
  [SavingPhase.UPLOADING]: 'Uploading',
}

export const MODE_LABELS: Record<RequestMode, string> = {
  [RequestMode.UNSPECIFIED]: 'Download',
  [RequestMode.WHEN_READY]: 'Download',
  [RequestMode.ASAP]: 'Play now',
}

/** Names the jobs no viewer asked for; empty for requests. */
export const AUTOMATIC_JOB_LABELS: Record<DownloadJobKind, string> = {
  [DownloadJobKind.UNSPECIFIED]: '',
  [DownloadJobKind.REQUEST]: '',
  [DownloadJobKind.UPGRADE]: 'Automatic upgrade',
  [DownloadJobKind.REDOWNLOAD]: 'Automatic re-download',
}

/** Why a re-download was queued, to follow its name. Empty when no reason was stored. */
export const REDOWNLOAD_REASON_LABELS: Record<RedownloadReason, string> = {
  [RedownloadReason.UNSPECIFIED]: '',
  [RedownloadReason.CONVERSION_RULE]: 'older conversion rule',
  [RedownloadReason.MISSING_AUDIO]: 'missing audio language',
  [RedownloadReason.MISSING_COPIES]: 'missing quality copies',
}

export const QUALITY_PRESET_LABELS: Record<QualityPreset, string> = {
  [QualityPreset.QUALITY_PRESET_UNSPECIFIED]: 'Not set',
  [QualityPreset.QUALITY_PRESET_4K_REMUX]: '4K Remux',
  [QualityPreset.QUALITY_PRESET_4K]: '4K',
  [QualityPreset.QUALITY_PRESET_1080P]: '1080p',
  [QualityPreset.QUALITY_PRESET_720P]: '720p',
  [QualityPreset.QUALITY_PRESET_PLAY_NOW]: 'Watchable floor',
}

/** A class of job that ranking has its own rules for: a kind and, for a request, a mode. */
export interface RankingClass {
  key: 'download' | 'play_now' | 'upgrade' | 'redownload'
  kind: DownloadJobKind
  /** Unspecified for the automatic kinds, whose rules have no mode. */
  mode: RequestMode
  label: string
}

/** Every class Check sources can judge by, named as the queue names its jobs. */
export const RANKING_CLASSES: readonly RankingClass[] = [
  {
    key: 'download',
    kind: DownloadJobKind.REQUEST,
    mode: RequestMode.WHEN_READY,
    label: MODE_LABELS[RequestMode.WHEN_READY],
  },
  {
    key: 'play_now',
    kind: DownloadJobKind.REQUEST,
    mode: RequestMode.ASAP,
    label: MODE_LABELS[RequestMode.ASAP],
  },
  {
    key: 'upgrade',
    kind: DownloadJobKind.UPGRADE,
    mode: RequestMode.UNSPECIFIED,
    label: AUTOMATIC_JOB_LABELS[DownloadJobKind.UPGRADE],
  },
  {
    key: 'redownload',
    kind: DownloadJobKind.REDOWNLOAD,
    mode: RequestMode.UNSPECIFIED,
    label: AUTOMATIC_JOB_LABELS[DownloadJobKind.REDOWNLOAD],
  },
]

/** The class of a job with this kind and mode. A request with no known mode is a Download. */
export function rankingClassOf(
  kind: DownloadJobKind,
  mode: RequestMode,
): RankingClass {
  const [download, playNow, ...automatic] = RANKING_CLASSES
  return (
    automatic.find((c) => c.kind === kind) ??
    (mode === RequestMode.ASAP ? playNow! : download!)
  )
}

export const PRIORITY_LABELS: Record<RequestPriority, string> = {
  [RequestPriority.UNSPECIFIED]: '—',
  [RequestPriority.HIGH]: 'High',
  [RequestPriority.MEDIUM]: 'Medium',
  [RequestPriority.LOW]: 'Low',
}

const DROP_REASON_LABELS: Record<CandidateDropReason, string> = {
  [CandidateDropReason.UNSPECIFIED]: 'Dropped',
  [CandidateDropReason.WRONG_TITLE]: 'Wrong title',
  [CandidateDropReason.LANGUAGE]: 'Language',
  [CandidateDropReason.RELEASE_TYPE]: 'Release type',
  [CandidateDropReason.THREE_D]: '3D',
  [CandidateDropReason.UPSCALED]: 'Upscaled',
  [CandidateDropReason.NOT_TORRENT]: 'Not a torrent',
  [CandidateDropReason.TOO_FEW_SEEDERS]: 'Too few seeders',
  [CandidateDropReason.UNKNOWN_SIZE]: 'Unknown size',
  [CandidateDropReason.NEEDS_REENCODING]: 'Needs re-encoding',
  [CandidateDropReason.BELOW_PLAY_NOW_FLOOR]: 'Below the Play now floor',
}

export const FILE_CHOICE_LABELS: Record<FileChoiceReason, string> = {
  [FileChoiceReason.UNSPECIFIED]: '',
  [FileChoiceReason.SOURCE_INDEX]: 'named by the source',
  [FileChoiceReason.LARGEST_VIDEO]: 'largest video file',
}

/** Shown beside a ranked offer that is too small per hour of runtime for its quality tier. */
export const BELOW_SIZE_FLOOR_LABEL = 'Small for its quality'

/** A verdict in a few words, with ranks counted from 1. */
export function verdictLabel(verdict: CandidateVerdict | undefined): string {
  const rank = verdict?.rank === undefined ? '' : ` #${verdict.rank + 1}`
  switch (verdict?.outcome) {
    case CandidateOutcome.KEPT:
      return `Kept${rank}`
    case CandidateOutcome.KEPT_BY_FALLBACK:
      return `Kept by fallback${rank}`
    case CandidateOutcome.NOT_STORED:
      return `Ranked${rank}, not stored`
    case CandidateOutcome.DROPPED:
      return DROP_REASON_LABELS[verdict.dropReason]
    default:
      return 'Unknown'
  }
}

/** Names an offer by its ranked position, and by its slot when a race moved it. */
export function offerLabel(ref: OfferRef | undefined): string {
  if (!ref) return 'an offer'
  const name = `offer #${ref.rank + 1}`
  return ref.slot === ref.rank
    ? name
    : `${name} (slot ${ref.slot + 1} after the race)`
}

/** Marks a queued job whose torrent another job is downloading, so jobs behind it go first. */
export const WAITING_FOR_TORRENT_LABEL = 'Waiting for torrent'
