// Conversions and shared errors between CinemaSourcesService wire types and the API's own values.
// Shared by the Cinema Sources router files; it registers no RPCs itself.
import {
  fromJson,
  type JsonValue,
  type MessageInitShape,
} from '@bufbuild/protobuf'
import { timestampFromDate, type Timestamp } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CandidateOutcome,
  CopyKind,
  CopyQueueStep,
  CopySkipReason,
  DownloadJobKind,
  DownloadJobStatus,
  DownloadStep,
  EvictionFactorKind,
  QualityPreset,
  RedownloadReason,
  RequestMode,
  RequestPriority,
  RequestStatus,
  SavingPhase,
  SourceTransport,
  ToneMap,
  VideoCodec,
  VideoRange,
  ViewerStep,
  CandidateDropReason as WireDropReason,
  type CandidateVerdictSchema,
  type ConversionProgress,
  type ConversionProgressSchema,
  type CopyProgress,
  type CopyProgressSchema,
  type CopyQueueEntry,
  type CopyQueueEntrySchema,
  type CopyQueueFile,
  type CopyQueueFileSchema,
  type DownloadedAudioTrack,
  type DownloaderStatus,
  type DownloaderStatusSchema,
  type DownloadJobEvent,
  type DownloadJobEventSchema,
  type DownloadJobSchema,
  type DownloadJobStats,
  type DownloadJobStatsSchema,
  type DownloadLocationSchema,
  type DownloadTaskSchema,
  type EvictionSchema,
  type GetCopyStatsResponseSchema,
  type GetMediaFileStorageResponseSchema,
  type LibraryStorageSchema,
  type MyRequestSchema,
  type PlannedCopySchema,
  type ProbedVideo,
  type QualityPresets,
  type QualityPresetsSchema,
  type RankedCandidateSchema,
  type RequestTarget,
  type SavingProgress,
  type SavingProgressSchema,
  type SetTitleAudioRequest,
  type SourceCandidateSchema,
  type SourceSchema,
  type SourceTarget,
  type SourceTargetSchema,
  type SpeedHistorySchema,
  type StoredObjectSchema,
  type StoredQuality,
  type TitleDownloadStatsSchema,
  type TitleRequestStatusSchema,
  type WatchDownloadStatsResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { NewAudioTrack } from '#/data/cinema/audio/types.js'
import { DOWNLOAD_JOB_EVENT_SCHEMAS } from '#/data/cinema/download-job-event/constants.js'
import type {
  DownloadJobEventItem,
  DownloadJobEventKindValue,
} from '#/data/cinema/download-job-event/types.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import {
  airDateForReleaseTime,
  isBeforeAirDateEnds,
  isLookingForRelease,
  isWaitingForRelease,
} from '#/data/cinema/download-job/release.js'
import type {
  DownloadJobKindValue,
  DownloadJobRow,
  DownloadJobStatusValue,
  DownloadStepValue,
  DownloadTarget,
  RedownloadReasonValue,
  RequestModeValue,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type { EvictionListItem } from '#/data/cinema/eviction/types.js'
import type {
  CopyKindValue,
  CopyPlanMediaFile,
  MediaFileQuality,
  StoredMediaFileObject,
} from '#/data/cinema/media-file/types.js'
import type { QualitySettingsPresets } from '#/data/cinema/quality-settings/types.js'
import type { MyRequestItem } from '#/data/cinema/request/types.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import type { EvictionFactorKindValue } from '#/db/schemas/cinema/storage.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonErrorReason,
  type CandidateDropReason,
  type CandidateRanking,
  type RankedCandidate,
} from '#/lib/addons/index.js'
import {
  audioLanguageSchema,
  maxItemsSchema,
  nonNegativeBigintSchema,
  nonNegativeIntSchema,
  normalizeLanguageCode,
  optionalFilenameSchema,
  parseInput,
  positiveIntSchema,
  requiredObjectIdSchema,
  tmdbTitleRefSchema,
} from '#/lib/validation.js'
import type { CatalogImageUrlSigner } from '#/routers/cinema/catalog-images.js'
import {
  matchTargetFromWire,
  qualityTierToWire,
  videoCodecName,
  type CatalogMatchTarget,
} from '#/routers/cinema/convert.js'
import { videoTier } from '#/routers/cinema/hls-ladder.js'
import {
  episodeDisplayTitle,
  type CopyStats,
  type PlannedCopy,
  type ProbedVideo as ProbedVideoValue,
} from '#/services/cinema-library/index.js'
import { RESOLUTION_HEIGHTS } from '#/services/cinema-sources/index.js'
import type { LibraryStorage } from '#/services/quotas/index.js'
import { z } from 'zod'

import { MAX_STATUS_TARGETS } from './constants.js'

// A link the add-on refuses or cannot serve needs fixing; a slow or down add-on may recover.
const ADDON_ERROR_CODES: Record<AddonErrorReason, Code> = {
  blocked: Code.InvalidArgument,
  invalid: Code.InvalidArgument,
  too_large: Code.InvalidArgument,
  timeout: Code.Unavailable,
  unavailable: Code.Unavailable,
}

/** A source row as a CinemaSourcesService Source message. */
export function sourceToWire(
  row: SourceRow,
): MessageInitShape<typeof SourceSchema> {
  return {
    id: row.id,
    manifestUrl: row.manifestUrl,
    name: row.name,
    enabled: row.enabled,
    lastCheckedAt: row.lastCheckedAt
      ? timestampFromDate(row.lastCheckedAt)
      : undefined,
    lastError: row.lastError ?? '',
    createdAt: timestampFromDate(row.createdAt),
  }
}

/** AlreadyExists error for a manifest link that is already registered. */
export function sourceExistsError(): ConnectError {
  return new ConnectError('source is already added', Code.AlreadyExists)
}

/** Runs an add-on call and converts any AddonError into a ConnectError with its reason. */
export async function withAddonErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof AddonError) {
      throw new ConnectError(err.message, ADDON_ERROR_CODES[err.reason])
    }
    throw err
  }
}

/** Validates a SourceTarget into a movie or episode catalog target. */
export function sourceTargetFromWire(
  target: SourceTarget | undefined,
): CatalogMatchTarget {
  return matchTargetFromWire(target?.target ?? { case: undefined })
}

const statusTargetsSchema = maxItemsSchema('targets', MAX_STATUS_TARGETS)

/** Validates the titles a status call asks about, refusing more than MAX_STATUS_TARGETS. */
export function statusTargetsFromWire(
  targets: SourceTarget[],
): CatalogMatchTarget[] {
  parseInput(statusTargetsSchema, targets)
  return targets.map(sourceTargetFromWire)
}

/** One add-on stream as a SourceCandidate message, for Super-Admins only. */
export function candidateToWire(
  source: SourceRow,
  candidate: AddonCandidate,
): MessageInitShape<typeof SourceCandidateSchema> {
  return {
    sourceId: source.id,
    sourceName: source.name,
    streamTitle: candidate.label,
    transport:
      candidate.source.kind === 'url'
        ? SourceTransport.HTTPS
        : SourceTransport.BITTORRENT,
    resolutionHeight: candidate.resolution
      ? RESOLUTION_HEIGHTS[candidate.resolution]
      : undefined,
    sizeBytes:
      candidate.sizeBytes === null ? undefined : BigInt(candidate.sizeBytes),
    seeders: candidate.seeders ?? undefined,
  }
}

// The wire list names the two Play now floor rules as one reason.
const DROP_REASON_TO_WIRE: Record<CandidateDropReason, WireDropReason> = {
  wrong_title: WireDropReason.WRONG_TITLE,
  stereo_3d: WireDropReason.THREE_D,
  upscaled: WireDropReason.UPSCALED,
  release_type: WireDropReason.RELEASE_TYPE,
  language: WireDropReason.LANGUAGE,
  not_torrent: WireDropReason.NOT_TORRENT,
  few_seeders: WireDropReason.TOO_FEW_SEEDERS,
  unknown_size: WireDropReason.UNKNOWN_SIZE,
  needs_reencode: WireDropReason.NEEDS_REENCODING,
  low_bitrate: WireDropReason.BELOW_PLAY_NOW_FLOOR,
  low_resolution: WireDropReason.BELOW_PLAY_NOW_FLOOR,
}

/** Every offered stream with its verdict, in ranked order, for Super-Admins only. */
export function rankingToWire(
  ranking: CandidateRanking,
  sourceOf: ReadonlyMap<AddonCandidate, SourceRow>,
): MessageInitShape<typeof RankedCandidateSchema>[] {
  return ranking.candidates.map((r) => ({
    candidate: candidateToWire(sourceOf.get(r.candidate)!, r.candidate),
    verdict: verdictToWire(r, ranking.usedFallback),
  }))
}

// Wire ranks count from 0, the picker's from 1.
function verdictToWire(
  r: RankedCandidate,
  usedFallback: boolean,
): MessageInitShape<typeof CandidateVerdictSchema> {
  const v = r.verdict
  switch (v.kind) {
    case 'stored':
      return {
        outcome: usedFallback
          ? CandidateOutcome.KEPT_BY_FALLBACK
          : CandidateOutcome.KEPT,
        rank: v.rank - 1,
        belowSizeFloor: r.belowSizeFloor === true,
      }
    case 'not_stored':
      return {
        outcome: CandidateOutcome.NOT_STORED,
        rank: v.rank - 1,
        belowSizeFloor: r.belowSizeFloor === true,
      }
    case 'dropped':
      return {
        outcome: CandidateOutcome.DROPPED,
        dropReason: DROP_REASON_TO_WIRE[v.reason],
      }
  }
}

/** What a viewer may request: a movie, an episode, or a whole season. */
export type RequestTargetValue =
  | DownloadTarget
  | { kind: 'season'; tmdbSeriesId: number; seasonNumber: number }

const requestTargetSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('tmdbMovieId'),
      value: positiveIntSchema('tmdb_movie_id'),
    }),
    z.object({
      case: z.literal('episode'),
      value: z.object({
        tmdbSeriesId: positiveIntSchema('tmdb_series_id'),
        seasonNumber: nonNegativeIntSchema('season_number'),
        episodeNumber: positiveIntSchema('episode_number'),
      }),
    }),
    z.object({
      case: z.literal('season'),
      value: z.object({
        tmdbSeriesId: positiveIntSchema('tmdb_series_id'),
        seasonNumber: nonNegativeIntSchema('season_number'),
      }),
    }),
  ],
  { error: 'target tmdb_movie_id, episode, or season is required' },
)

/** Validates a RequestTarget into a movie, episode, or season. */
export function requestTargetFromWire(
  target: RequestTarget | undefined,
): RequestTargetValue {
  const parsed = parseInput(
    requestTargetSchema,
    target?.target ?? { case: undefined },
  )
  switch (parsed.case) {
    case 'tmdbMovieId':
      return { kind: 'movie', tmdbMovieId: parsed.value }
    case 'episode':
      return { kind: 'episode', ...parsed.value }
    case 'season':
      return { kind: 'season', ...parsed.value }
  }
}

/** The stored mode for a wire RequestMode; unspecified means Download. */
export function requestModeFromWire(mode: RequestMode): RequestModeValue {
  return mode === RequestMode.ASAP ? 'asap' : 'when_ready'
}

/** The main audio language a request names, or null when it leaves the title's own. */
export function requestAudioFromWire(audioLanguage: string): string | null {
  return parseInput(audioLanguageSchema, audioLanguage) || null
}

const titleAudioTitleSchema = tmdbTitleRefSchema('title')
const requiredAudioLanguageSchema = audioLanguageSchema.min(
  1,
  'audio_language is required',
)

/** Validates the title and main audio language of a SetTitleAudio request. */
export function titleAudioFromWire(req: SetTitleAudioRequest): {
  title: AudioTitle
  language: string
} {
  return {
    title: parseInput(titleAudioTitleSchema, req.title),
    language: parseInput(requiredAudioLanguageSchema, req.audioLanguage),
  }
}

/** InvalidArgument error for a Play now request for a whole season. */
export function seasonRelayModeError(): ConnectError {
  return new ConnectError(
    'play now is for a movie or a single episode, not a season',
    Code.InvalidArgument,
  )
}

export function unreleasedPlayNowError(): ConnectError {
  return new ConnectError(
    'play now is not available before an episode airs',
    Code.FailedPrecondition,
  )
}

export function episodeNoAirDateError(): ConnectError {
  return new ConnectError(
    'the episode has no air date yet',
    Code.FailedPrecondition,
  )
}

export function movieNotReleasedError(): ConnectError {
  return new ConnectError(
    'the movie has not been released yet',
    Code.FailedPrecondition,
  )
}

/** A movie or episode as a SourceTarget message. */
export function downloadTargetToWire(
  target: DownloadTarget,
): MessageInitShape<typeof SourceTargetSchema> {
  return target.kind === 'movie'
    ? { target: { case: 'tmdbMovieId', value: target.tmdbMovieId } }
    : {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: target.tmdbSeriesId,
            seasonNumber: target.seasonNumber,
            episodeNumber: target.episodeNumber,
          },
        },
      }
}

/**
 * The neutral status a viewer sees for a title, from whether it is playable and its newest
 * job. A ready job whose file is gone counts as not requested, so the title can be asked again.
 */
export function requestStatusToWire(
  inLibrary: boolean,
  jobStatus: DownloadJobStatusValue | undefined,
): RequestStatus {
  if (inLibrary) {
    return RequestStatus.READY
  }
  switch (jobStatus) {
    case 'queued':
      return RequestStatus.REQUESTED
    case 'downloading':
      return RequestStatus.PREPARING
    case 'unavailable':
      return RequestStatus.UNAVAILABLE
    case 'cancelled':
      return RequestStatus.CANCELLED
    default:
      return RequestStatus.NOT_REQUESTED
  }
}

// Viewers never see the downloader's own step names, only these.
const DOWNLOAD_STEP_TO_VIEWER: Record<DownloadStepValue, ViewerStep> = {
  connecting: ViewerStep.CONNECTING,
  downloading: ViewerStep.DOWNLOADING,
  preparing_playback: ViewerStep.GETTING_READY_TO_PLAY,
  converting: ViewerStep.FINISHING_UP,
  saving: ViewerStep.FINISHING_UP,
  waiting_for_disk: ViewerStep.WAITING_FOR_SPACE,
  copying: ViewerStep.FINISHING_UP,
  waiting_for_copies: ViewerStep.FINISHING_UP,
  waiting_for_conversion: ViewerStep.FINISHING_UP,
  converting_audio: ViewerStep.FINISHING_UP,
  extracting_subtitles: ViewerStep.FINISHING_UP,
}

/**
 * The step a viewer sees for a job. Queued is Waiting for release before its release time,
 * then Looking for release for a fresh release (see isLookingForRelease) or Finding a copy
 * until candidates are chosen, then Waiting in line, or Low storage while it waits for room to
 * start. A downloading job shows the downloader's step, or Trying another copy after a failed
 * copy until the next one moves bytes, or Low storage while its file waits for space. A job that ended for lack of space is No space rather than Unavailable.
 */
export function viewerStepFor(
  job: DownloadJobRow,
  now = new Date(),
): ViewerStep {
  switch (job.status) {
    case 'queued':
      if (isWaitingForRelease(job, now)) {
        return ViewerStep.WAITING_FOR_RELEASE
      }
      if (job.waitReason === 'low_storage') {
        return ViewerStep.LOW_STORAGE
      }
      if (isLookingForRelease(job, now)) {
        return ViewerStep.LOOKING_FOR_RELEASE
      }
      return job.candidates
        ? ViewerStep.WAITING_IN_LINE
        : ViewerStep.FINDING_A_COPY
    case 'downloading': {
      // A copy that gave up waiting clears the retry time while the job goes on.
      if (job.waitReason === 'low_storage' && job.notBefore !== null) {
        return ViewerStep.LOW_STORAGE
      }
      const step = job.downloaderStep
      if (job.attempts > 0 && (step === null || step === 'connecting')) {
        return ViewerStep.TRYING_ANOTHER_COPY
      }
      return step === null
        ? ViewerStep.CONNECTING
        : DOWNLOAD_STEP_TO_VIEWER[step]
    }
    case 'ready':
      return ViewerStep.READY
    case 'unavailable':
      return job.waitReason === 'low_storage'
        ? ViewerStep.NO_SPACE
        : ViewerStep.UNAVAILABLE
    case 'cancelled':
      return ViewerStep.CANCELLED
  }
}

/**
 * The episode's air date while the viewer sees Waiting for release, and while they see Looking
 * for release until the air date ends in UTC. Otherwise empty.
 */
export function viewerAirDateFor(job: DownloadJobRow, now: Date): string {
  const step = viewerStepFor(job, now)
  const shown =
    step === ViewerStep.WAITING_FOR_RELEASE ||
    (step === ViewerStep.LOOKING_FOR_RELEASE && isBeforeAirDateEnds(job, now))
  return shown && job.releaseAt ? airDateForReleaseTime(job.releaseAt) : ''
}

/** When sources were last asked for a job and are asked next, as the wire carries them. */
interface CheckTimes {
  lastCheckedAt?: Timestamp
  nextCheckAt?: Timestamp
}

// The next check is the next ranking time, which only a queued job without candidates has.
function checkTimesFor(job: DownloadJobRow): CheckTimes {
  const searching = job.status === 'queued' && job.candidates === null
  return {
    lastCheckedAt: job.lastCheckedAt
      ? timestampFromDate(job.lastCheckedAt)
      : undefined,
    nextCheckAt:
      searching && job.nextRankAt
        ? timestampFromDate(job.nextRankAt)
        : undefined,
  }
}

/** A job's check times while the viewer sees Looking for release, otherwise none. */
export function viewerCheckTimesFor(
  job: DownloadJobRow,
  now: Date,
): CheckTimes {
  return viewerStepFor(job, now) === ViewerStep.LOOKING_FOR_RELEASE
    ? checkTimesFor(job)
    : {}
}

/** Whole percent downloaded, only while the viewer sees Downloading and the total is known. */
export function viewerPercentFor(job: DownloadJobRow): number | undefined {
  if (
    viewerStepFor(job) !== ViewerStep.DOWNLOADING ||
    job.totalBytes === null ||
    job.totalBytes <= 0n
  ) {
    return undefined
  }
  const percent = Number((job.downloadedBytes * 100n) / job.totalBytes)
  return Math.min(100, Math.max(0, percent))
}

/** A title's original and saved main audio languages, and those of its stored copy. */
export interface TitleAudioInfo {
  original: string | null
  main: string | null
  stored: string[]
}

/**
 * A title's status as a viewer sees it, from whether it is playable and the newest job the
 * viewer asked for. The step is left unset when the title counts as not requested. cancelledBy
 * names who cancelled the job, and is sent only while the title shows as cancelled.
 * othersWaiting says another viewer's job for the title waits for its release.
 */
export function titleRequestStatusToWire(
  target: DownloadTarget,
  inLibrary: boolean,
  job: DownloadJobRow | undefined,
  audio?: TitleAudioInfo,
  cancelledBy = '',
  othersWaiting = false,
): MessageInitShape<typeof TitleRequestStatusSchema> {
  const status = requestStatusToWire(inLibrary, job?.status)
  const requested = job && status !== RequestStatus.NOT_REQUESTED
  // One clock for the step and the air date, so they always agree.
  const now = new Date()
  return {
    target: downloadTargetToWire(target),
    status,
    step: requested ? viewerStepFor(job, now) : ViewerStep.UNSPECIFIED,
    percent: requested ? viewerPercentFor(job) : undefined,
    mode: activeJobModeToWire(job),
    originalLanguage: audio?.original ?? '',
    mainAudioLanguage: audio?.main ?? '',
    storedAudioLanguages: audio?.stored ?? [],
    cancelledBy: status === RequestStatus.CANCELLED ? cancelledBy : '',
    airDate: requested ? viewerAirDateFor(job, now) : '',
    ...(requested ? viewerCheckTimesFor(job, now) : {}),
    othersWaiting,
  }
}

// Episode display titles end in a season and episode tag, as episodeDisplayTitle writes them.
const EPISODE_TAG = / S\d{2,}E\d{2,}$/

/**
 * One of the viewer's own requests as a MyRequest message. Never names sources or candidates.
 * cancelledBy names who cancelled the job, and is sent only for a cancelled job.
 */
export function myRequestToWire(
  { request, job, libraryId, finished }: MyRequestItem,
  imageUrl: CatalogImageUrlSigner,
  cancelledBy = '',
): MessageInitShape<typeof MyRequestSchema> {
  const now = new Date()
  return {
    id: request.id,
    target: downloadTargetToWire(downloadJobTarget(job)),
    displayTitle: job.displayTitle,
    seriesTitle:
      job.tmdbSeriesId === null
        ? ''
        : job.displayTitle.replace(EPISODE_TAG, ''),
    mode: requestModeToWire(request.mode),
    step: viewerStepFor(job, now),
    percent: viewerPercentFor(job),
    requestedAt: timestampFromDate(request.createdAt),
    libraryId: libraryId ?? '',
    episodeTitle: job.episodeTitle ?? '',
    posterUrl: imageUrl('poster', job.posterPath),
    stillUrl: imageUrl('still', job.stillPath),
    autoQueued: request.autoQueued && !finished,
    cancelledBy: job.status === 'cancelled' ? cancelledBy : '',
    airDate: viewerAirDateFor(job, now),
    ...viewerCheckTimesFor(job, now),
  }
}

/** AlreadyExists error for a request whose title is already playable in the library. */
export function titleInLibraryError(): ConnectError {
  return new ConnectError('title is already in the library', Code.AlreadyExists)
}

// Neutral on purpose: viewers never learn the cap, usage, or anything about sources.
export function libraryFullError(): ConnectError {
  return new ConnectError('Cinema is full right now', Code.ResourceExhausted)
}

const JOB_STATUS_TO_WIRE: Record<DownloadJobStatusValue, DownloadJobStatus> = {
  queued: DownloadJobStatus.QUEUED,
  downloading: DownloadJobStatus.DOWNLOADING,
  ready: DownloadJobStatus.READY,
  unavailable: DownloadJobStatus.UNAVAILABLE,
  cancelled: DownloadJobStatus.CANCELLED,
}

const JOB_KIND_TO_WIRE: Record<DownloadJobKindValue, DownloadJobKind> = {
  request: DownloadJobKind.REQUEST,
  upgrade: DownloadJobKind.UPGRADE,
  redownload: DownloadJobKind.REDOWNLOAD,
}

const REDOWNLOAD_REASON_TO_WIRE: Record<
  RedownloadReasonValue,
  RedownloadReason
> = {
  conversion_rule: RedownloadReason.CONVERSION_RULE,
  missing_audio: RedownloadReason.MISSING_AUDIO,
  missing_copies: RedownloadReason.MISSING_COPIES,
}

const JOB_KIND_FROM_WIRE = new Map(
  Object.entries(JOB_KIND_TO_WIRE).map(
    ([value, wire]) => [wire, value as DownloadJobKindValue] as const,
  ),
)

/** The stored kind for a wire DownloadJobKind, or null when it is unspecified. */
export function jobKindFromWire(
  kind: DownloadJobKind,
): DownloadJobKindValue | null {
  return JOB_KIND_FROM_WIRE.get(kind) ?? null
}

const JOB_STATUS_FROM_WIRE = new Map(
  Object.entries(JOB_STATUS_TO_WIRE).map(
    ([value, wire]) => [wire, value as DownloadJobStatusValue] as const,
  ),
)

/** The stored statuses for a list filter; InvalidArgument for unspecified or unknown values. */
export function jobStatusesFromWire(
  statuses: readonly DownloadJobStatus[],
): DownloadJobStatusValue[] {
  return statuses.map((status) => {
    const value = JOB_STATUS_FROM_WIRE.get(status)
    if (!value) {
      throw new ConnectError('statuses is not valid', Code.InvalidArgument)
    }
    return value
  })
}

const PRIORITY_TO_WIRE: Record<RequestPriorityValue, RequestPriority> = {
  high: RequestPriority.HIGH,
  medium: RequestPriority.MEDIUM,
  low: RequestPriority.LOW,
}

const MODE_TO_WIRE: Record<RequestModeValue, RequestMode> = {
  when_ready: RequestMode.WHEN_READY,
  asap: RequestMode.ASAP,
}

const DOWNLOAD_STEP_TO_WIRE: Record<DownloadStepValue, DownloadStep> = {
  connecting: DownloadStep.CONNECTING,
  downloading: DownloadStep.DOWNLOADING,
  preparing_playback: DownloadStep.PREPARING_PLAYBACK,
  converting: DownloadStep.CONVERTING,
  saving: DownloadStep.SAVING,
  waiting_for_disk: DownloadStep.WAITING_FOR_DISK,
  copying: DownloadStep.COPYING,
  waiting_for_copies: DownloadStep.WAITING_FOR_COPIES,
  waiting_for_conversion: DownloadStep.WAITING_FOR_CONVERSION,
  converting_audio: DownloadStep.CONVERTING_AUDIO,
  extracting_subtitles: DownloadStep.EXTRACTING_SUBTITLES,
}

const DOWNLOAD_STEP_FROM_WIRE = new Map(
  Object.entries(DOWNLOAD_STEP_TO_WIRE).map(
    ([value, wire]) => [wire, value as DownloadStepValue] as const,
  ),
)

export function requestModeToWire(mode: RequestModeValue): RequestMode {
  return MODE_TO_WIRE[mode]
}

// Queued and downloading jobs are active; the rest are history.
function isActive(job: { status: DownloadJobStatusValue }): boolean {
  return job.status === 'queued' || job.status === 'downloading'
}

/** The mode a viewer sees for a title: its job's mode while the job is queued or downloading. */
export function activeJobModeToWire(
  job: { status: DownloadJobStatusValue; mode: RequestModeValue } | undefined,
): RequestMode {
  return job && isActive(job) ? MODE_TO_WIRE[job.mode] : RequestMode.UNSPECIFIED
}

export function requestPriorityToWire(
  priority: RequestPriorityValue,
): RequestPriority {
  return PRIORITY_TO_WIRE[priority]
}

/** The wire DownloadStep for a stored step; unspecified when none is stored. */
export function downloadStepToWire(
  step: DownloadStepValue | null,
): DownloadStep {
  return step === null ? DownloadStep.UNSPECIFIED : DOWNLOAD_STEP_TO_WIRE[step]
}

/** The stored step for a wire DownloadStep; null for unspecified or an unknown value. */
export function downloadStepFromWire(
  step: DownloadStep,
): DownloadStepValue | null {
  return DOWNLOAD_STEP_FROM_WIRE.get(step) ?? null
}

/** A candidate stored on a job as a SourceCandidate message, for Super-Admins only. */
export function storedCandidateToWire(
  c: StoredCandidate,
): MessageInitShape<typeof SourceCandidateSchema> {
  return {
    sourceId: c.sourceId,
    sourceName: c.sourceName,
    streamTitle: c.streamTitle,
    transport:
      c.transport === 'https'
        ? SourceTransport.HTTPS
        : SourceTransport.BITTORRENT,
    resolutionHeight: c.resolutionHeight,
    sizeBytes: c.sizeBytes === undefined ? undefined : BigInt(c.sizeBytes),
    seeders: c.seeders,
  }
}

/**
 * A job row as a DownloadJob message, for Super-Admins only. The names of the viewers who asked
 * for it come from the job's log, so the caller loads them.
 */
export function downloadJobToWire(
  row: DownloadJobRow,
  requesterNames: string[] = [],
): MessageInitShape<typeof DownloadJobSchema> {
  return {
    id: row.id,
    target: downloadTargetToWire(downloadJobTarget(row)),
    displayTitle: row.displayTitle,
    priority: PRIORITY_TO_WIRE[row.priority],
    status: JOB_STATUS_TO_WIRE[row.status],
    candidates: (row.candidates ?? []).map(storedCandidateToWire),
    attempts: row.attempts,
    downloadedBytes: row.downloadedBytes,
    totalBytes: row.totalBytes ?? undefined,
    error: row.error ?? '',
    mediaFileId: row.mediaFileId ?? '',
    createdAt: timestampFromDate(row.createdAt),
    updatedAt: timestampFromDate(row.updatedAt),
    step: downloadStepToWire(row.downloaderStep),
    kind: JOB_KIND_TO_WIRE[row.kind],
    mode: requestModeToWire(row.mode),
    redownloadReason: row.redownloadReason
      ? REDOWNLOAD_REASON_TO_WIRE[row.redownloadReason]
      : RedownloadReason.UNSPECIFIED,
    audioLanguage: row.audioLanguage ?? '',
    requestedAudioLanguage: row.requestedAudioLanguage ?? '',
    originalLanguage: row.originalLanguage ?? '',
    requesterNames,
    targetPreset: row.targetPreset
      ? QUALITY_PRESET_TO_WIRE[row.targetPreset]
      : QualityPreset.QUALITY_PRESET_UNSPECIFIED,
    ...checkTimesFor(row),
    lookingForRelease: isLookingForRelease(row, new Date()),
  }
}

type EventCase = NonNullable<DownloadJobEvent['details']['case']>

const EVENT_CASES: Record<DownloadJobEventKindValue, EventCase> = {
  ranked: 'ranked',
  requeued: 'requeued',
  requested: 'requested',
  joined: 'joined',
  claimed: 'claimed',
  attempt_started: 'attemptStarted',
  step_changed: 'stepChanged',
  race_finished: 'raceFinished',
  file_chosen: 'fileChosen',
  attempt_failed: 'attemptFailed',
  released: 'released',
  serving_started: 'servingStarted',
  stall_started: 'stallStarted',
  stall_ended: 'stallEnded',
  finished: 'finished',
  unavailable: 'unavailable',
  cancelled: 'cancelled',
  first_frame: 'firstFrame',
  buffering: 'buffering',
  storage_wait: 'storageWait',
  copy_started: 'copyStarted',
}

/** A stored event as a DownloadJobEvent message, for Super-Admins only. */
export function downloadJobEventToWire({
  event,
  user,
}: DownloadJobEventItem): MessageInitShape<typeof DownloadJobEventSchema> {
  const value = fromJson(
    DOWNLOAD_JOB_EVENT_SCHEMAS[event.kind],
    event.details as JsonValue,
    // Rows written by an older build may carry fields this build no longer knows.
    { ignoreUnknownFields: true },
  )
  return {
    id: String(event.id),
    occurredAt: timestampFromDate(event.occurredAt),
    userId: event.userId ?? '',
    userName: user?.name ?? '',
    // The kind picks both the case and the schema the details were stored with.
    details: {
      case: EVENT_CASES[event.kind],
      value,
    } as DownloadJobEvent['details'],
  }
}

/** The candidate a leased job should try next, or null when it has none left. */
export function nextCandidate(row: DownloadJobRow): StoredCandidate | null {
  return row.candidates?.[row.attempts] ?? null
}

function locationToWire(
  candidate: StoredCandidate,
): MessageInitShape<typeof DownloadLocationSchema> {
  return candidate.transport === 'https'
    ? { location: { case: 'httpsUrl', value: candidate.httpsUrl ?? '' } }
    : {
        location: {
          case: 'torrent',
          value: {
            infoHash: candidate.infoHash ?? '',
            fileIndex: candidate.fileIndex,
            trackers: candidate.trackers ?? [],
          },
        },
      }
}

function sizeToWire(candidate: StoredCandidate): bigint | undefined {
  return candidate.sizeBytes === undefined
    ? undefined
    : BigInt(candidate.sizeBytes)
}

// Fields every task for a leased job carries.
function leasedTaskBase(row: DownloadJobRow) {
  return {
    jobId: row.id,
    leaseToken: row.leaseToken ?? '',
    leaseExpiresAt: row.leaseExpiresAt
      ? timestampFromDate(row.leaseExpiresAt)
      : undefined,
    target: downloadTargetToWire(downloadJobTarget(row)),
    mode: requestModeToWire(row.mode),
    ...taskAudioToWire(row),
    kind: JOB_KIND_TO_WIRE[row.kind],
  }
}

// The viewer's language wins over the title's original one, empty when neither is known.
function jobAudioLanguage(row: DownloadJobRow): string {
  return row.audioLanguage ?? row.originalLanguage ?? ''
}

// Without any language there is nothing to check.
function taskAudioToWire(row: DownloadJobRow): {
  audioLanguage: string
  checkAudio: boolean
} {
  const audioLanguage = jobAudioLanguage(row)
  return { audioLanguage, checkAudio: row.audioCheck && audioLanguage !== '' }
}

/** A leased job and its next candidate as a DownloadTask message for the downloader. */
export function downloadTaskToWire(
  row: DownloadJobRow,
  candidate: StoredCandidate,
): MessageInitShape<typeof DownloadTaskSchema> {
  return {
    ...leasedTaskBase(row),
    location: locationToWire(candidate),
    sizeBytes: sizeToWire(candidate),
  }
}

/** The untried candidates a Play now job races, by their index in the job's ranked list. */
export function raceCandidates(
  row: DownloadJobRow,
  count: number,
): { index: number; candidate: StoredCandidate }[] {
  return (row.candidates ?? [])
    .map((candidate, index) => ({ index, candidate }))
    .slice(row.attempts, row.attempts + count)
}

/** A leased Play now job as a DownloadTask that races the given candidates. */
export function raceTaskToWire(
  row: DownloadJobRow,
  race: { index: number; candidate: StoredCandidate }[],
): MessageInitShape<typeof DownloadTaskSchema> {
  return {
    ...leasedTaskBase(row),
    race: race.map(({ index, candidate }) => ({
      candidateIndex: index,
      location: locationToWire(candidate),
      sizeBytes: sizeToWire(candidate),
    })),
  }
}

/** FailedPrecondition error for a downloader call whose job was cancelled or lease lost. */
/** Postgres or another backing service went away mid-request; a later retry may work. */
export function serviceUnavailableError(): ConnectError {
  return new ConnectError(
    'a backing service is unavailable, try again',
    Code.Unavailable,
  )
}

export function staleLeaseError(): ConnectError {
  return new ConnectError(
    'job was cancelled or its lease was lost',
    Code.FailedPrecondition,
  )
}

/** The copy calls' error once the finished job's file was never stored, or was removed or replaced. */
export function copyFileGoneError(): ConnectError {
  return new ConnectError(
    "the job's file was not stored or is gone",
    Code.FailedPrecondition,
  )
}

/** The copy calls' error for a kind the file does not wait for: never planned, added or skipped. */
export function copyNotPendingError(): ConnectError {
  return new ConnectError(
    'the file does not wait for this copy',
    Code.FailedPrecondition,
  )
}

/** The shared Cinema library's cap and usage as a LibraryStorage message. */
export function libraryStorageToWire(
  storage: LibraryStorage,
): MessageInitShape<typeof LibraryStorageSchema> {
  return {
    capBytes: storage.capBytes ?? undefined,
    storedBytes: storage.storedBytes,
    handUploadsInFlightBytes: storage.handUploadsInFlightBytes,
    downloadsInFlightBytes: storage.downloadsInFlightBytes,
  }
}

// How the copies card names a file's title, with the year telling remakes apart.
function copyTitle({ movie, episode, series }: CopyPlanMediaFile): string {
  if (episode && series) {
    return episodeDisplayTitle(
      series.title,
      episode.seasonNumber,
      episode.episodeNumber,
    )
  }
  const title = movie?.title ?? ''
  return movie?.releaseYear ? `${title} (${movie.releaseYear})` : title
}

/** The library's copy counts as a GetCopyStatsResponse message. */
export function copyStatsToWire(
  stats: CopyStats,
): MessageInitShape<typeof GetCopyStatsResponseSchema> {
  return {
    waitingTitles: stats.waiting,
    uncheckedTitles: stats.unchecked,
    copyBytes: stats.copyBytes,
    failed: stats.failed.map((file) => ({
      displayTitle: copyTitle(file),
      kinds: file.failedCopyKinds.map(copyKindToWire),
    })),
    dolbyVision5Titles: stats.dolbyVision5.map(copyTitle),
  }
}

/** A file's objects still in storage, as the data layer orders them, with their total. */
export function mediaFileStorageToWire(
  objects: StoredMediaFileObject[],
): MessageInitShape<typeof GetMediaFileStorageResponseSchema> {
  // Variants come oldest first, so the first is the original and the rest are copies, also when
  // the original itself was released.
  const stored = objects.flatMap(({ sizeBytes, ...object }, index) =>
    sizeBytes === null
      ? []
      : [{ sizeBytes, object: storedObjectToWire(object, index > 0) }],
  )
  return {
    totalBytes: stored.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0n),
    objects: stored,
  }
}

function storedObjectToWire(
  {
    variant,
    audio,
    isAacFallback,
    subtitle,
    layout,
  }: Omit<StoredMediaFileObject, 'sizeBytes'>,
  isCopy: boolean,
): MessageInitShape<typeof StoredObjectSchema>['object'] {
  if (variant) {
    const codec = videoCodecName(layout?.codec)
    const tier = videoTier(layout)
    return {
      case: 'video',
      value: {
        isCopy,
        codec: codec && VIDEO_CODEC_TO_WIRE[codec],
        tier: tier ? qualityTierToWire(tier) : undefined,
      },
    }
  }
  if (audio) {
    return {
      case: 'audio',
      value: {
        language: audio.language ?? '',
        label: audio.label,
        codec: audio.codec,
        channels: audio.channels,
        isAacFallback,
      },
    }
  }
  if (subtitle) {
    return {
      case: 'subtitle',
      value: {
        language: subtitle.language ?? '',
        label: subtitle.label,
        isForced: subtitle.isForced,
      },
    }
  }
  return { case: 'mp4', value: {} }
}

/** An eviction as an Eviction message. The target is unset once the title left the catalog. */
export function evictionToWire({
  eviction,
  movie,
  episode,
  series,
}: EvictionListItem): MessageInitShape<typeof EvictionSchema> {
  const target: DownloadTarget | null = movie
    ? { kind: 'movie', tmdbMovieId: movie.tmdbId }
    : episode && series
      ? { kind: 'episode', tmdbSeriesId: series.tmdbId, ...episode }
      : null
  return {
    id: eviction.id,
    target: target ? downloadTargetToWire(target) : undefined,
    displayTitle: eviction.displayTitle,
    sizeBytes: eviction.sizeBytes,
    lastActivityAt: timestampFromDate(eviction.lastActivityAt),
    evictedAt: timestampFromDate(eviction.evictedAt),
    keepScore: eviction.keepScore,
    factors: eviction.factors.map((f) => ({
      kind: EVICTION_FACTOR_TO_WIRE[f.kind],
      value: f.value,
    })),
  }
}

const EVICTION_FACTOR_TO_WIRE: Record<
  EvictionFactorKindValue,
  EvictionFactorKind
> = {
  partly_watched: EvictionFactorKind.PARTLY_WATCHED,
  next_up: EvictionFactorKind.NEXT_UP,
  recently_added: EvictionFactorKind.RECENTLY_ADDED,
  pilot: EvictionFactorKind.PILOT,
  hand_upload: EvictionFactorKind.HAND_UPLOAD,
  plays: EvictionFactorKind.PLAYS,
  distinct_viewers: EvictionFactorKind.DISTINCT_VIEWERS,
  requests: EvictionFactorKind.REQUESTS,
  fair_share: EvictionFactorKind.FAIR_SHARE,
  my_list: EvictionFactorKind.MY_LIST,
}

/** FailedPrecondition error for a relay call on a job that is not Play now. */
export function notRelayJobError(): ConnectError {
  return new ConnectError('job is not a Play now job', Code.FailedPrecondition)
}

/** NotFound error when a title has no relay job a viewer can watch. */
export function noRelayPlaybackError(): ConnectError {
  return new ConnectError('no Play now job for this title', Code.NotFound)
}

export function playbackReportLimitError(): ConnectError {
  return new ConnectError(
    'playback report limit reached',
    Code.ResourceExhausted,
  )
}

const QUALITY_PRESET_FROM_WIRE: Partial<
  Record<QualityPreset, NonNullable<MediaFileQuality['matchedPreset']>>
> = {
  [QualityPreset.QUALITY_PRESET_4K_REMUX]: '4k_remux',
  [QualityPreset.QUALITY_PRESET_4K]: '4k',
  [QualityPreset.QUALITY_PRESET_1080P]: '1080p',
  [QualityPreset.QUALITY_PRESET_720P]: '720p',
  [QualityPreset.QUALITY_PRESET_PLAY_NOW]: 'play_now',
}

const QUALITY_PRESET_TO_WIRE: Record<
  NonNullable<MediaFileQuality['matchedPreset']>,
  QualityPreset
> = {
  '4k_remux': QualityPreset.QUALITY_PRESET_4K_REMUX,
  '4k': QualityPreset.QUALITY_PRESET_4K,
  '1080p': QualityPreset.QUALITY_PRESET_1080P,
  '720p': QualityPreset.QUALITY_PRESET_720P,
  play_now: QualityPreset.QUALITY_PRESET_PLAY_NOW,
}

export function qualityPresetsToWire(
  presets: QualitySettingsPresets,
): MessageInitShape<typeof QualityPresetsSchema> {
  return {
    whenReady: QUALITY_PRESET_TO_WIRE[presets.whenReadyPreset],
    upgrade: QUALITY_PRESET_TO_WIRE[presets.upgradePreset],
  }
}

// Play now is fixed to its own mode, so no other mode may pick it.
function modePresetSchema(field: string) {
  return z.enum(['4k_remux', '4k', '1080p', '720p'], {
    error: `presets.${field} must be a preset other than Play now`,
  })
}

const qualityPresetsSchema = z.object({
  whenReadyPreset: modePresetSchema('when_ready'),
  upgradePreset: modePresetSchema('upgrade'),
})

/** The presets a Super-Admin sets; every mode needs one, and none may be Play now. */
export function qualityPresetsFromWire(
  presets: QualityPresets | undefined,
): QualitySettingsPresets {
  if (!presets) {
    throw new ConnectError('presets is required', Code.InvalidArgument)
  }
  return parseInput(qualityPresetsSchema, {
    whenReadyPreset: QUALITY_PRESET_FROM_WIRE[presets.whenReady],
    upgradePreset: QUALITY_PRESET_FROM_WIRE[presets.upgrade],
  })
}

const VIDEO_CODEC_FROM_WIRE: Partial<
  Record<VideoCodec, NonNullable<MediaFileQuality['videoCodec']>>
> = {
  [VideoCodec.H264]: 'h264',
  [VideoCodec.HEVC]: 'hevc',
  [VideoCodec.AV1]: 'av1',
}

const storedQualitySchema = z.object({
  height: positiveIntSchema('quality.height'),
  videoCodec: z.enum(['h264', 'hevc', 'av1'], {
    error: 'quality.video_codec is required',
  }),
  durationMs: nonNegativeBigintSchema.min(1n, {
    error: 'quality.duration_ms must be positive',
  }),
  matchedPreset: z.enum(['4k_remux', '4k', '1080p', '720p', 'play_now'], {
    error: 'quality.matched_preset is required',
  }),
})

/** The probed quality a downloader reports on finish; every field is required. */
export function storedQualityFromWire(
  quality: StoredQuality | undefined,
): MediaFileQuality {
  if (!quality) {
    throw new ConnectError('quality is required', Code.InvalidArgument)
  }
  return parseInput(storedQualitySchema, {
    height: quality.height,
    videoCodec: VIDEO_CODEC_FROM_WIRE[quality.videoCodec],
    durationMs: quality.durationMs,
    matchedPreset: QUALITY_PRESET_FROM_WIRE[quality.matchedPreset],
  })
}

const VIDEO_RANGE_FROM_WIRE: Partial<
  Record<VideoRange, ProbedVideoValue['range']>
> = {
  [VideoRange.SDR]: 'sdr',
  [VideoRange.PQ]: 'pq',
  [VideoRange.HLG]: 'hlg',
}

const probedVideoSchema = z.object({
  width: positiveIntSchema('video.width'),
  height: positiveIntSchema('video.height'),
  codec: z.enum(['h264', 'hevc', 'av1'], {
    error: 'video.codec is required',
  }),
  range: z.enum(['sdr', 'pq', 'hlg'], { error: 'video.range is required' }),
  dolbyVisionProfile: nonNegativeIntSchema(
    'video.dolby_vision_profile',
  ).nullable(),
  bitrate: nonNegativeBigintSchema.transform(Number),
})

/** The converted video a downloader probed before asking for its copy plan. */
export function probedVideoFromWire(
  video: ProbedVideo | undefined,
): ProbedVideoValue {
  if (!video) {
    throw new ConnectError('video is required', Code.InvalidArgument)
  }
  return parseInput(probedVideoSchema, {
    width: video.width,
    height: video.height,
    codec: VIDEO_CODEC_FROM_WIRE[video.codec],
    range: VIDEO_RANGE_FROM_WIRE[video.range],
    dolbyVisionProfile: video.dolbyVisionProfile ?? null,
    bitrate: video.bitrate,
  })
}

const COPY_KIND_TO_WIRE: Record<CopyKindValue, CopyKind> = {
  h264_1080p: CopyKind.H264_1080P,
  h264_720p: CopyKind.H264_720P,
  h264_480p: CopyKind.H264_480P,
  hevc_4k: CopyKind.HEVC_4K,
  hevc_1080p: CopyKind.HEVC_1080P,
  hevc_720p: CopyKind.HEVC_720P,
}

const VIDEO_CODEC_TO_WIRE: Record<
  NonNullable<MediaFileQuality['videoCodec']>,
  VideoCodec
> = {
  h264: VideoCodec.H264,
  hevc: VideoCodec.HEVC,
  av1: VideoCodec.AV1,
}

const TONE_MAP_TO_WIRE: Record<PlannedCopy['toneMap'], ToneMap> = {
  none: ToneMap.NONE,
  pq_to_sdr: ToneMap.PQ_TO_SDR,
  hlg_to_sdr: ToneMap.HLG_TO_SDR,
}

const COPY_KIND_FROM_WIRE = Object.fromEntries(
  Object.entries(COPY_KIND_TO_WIRE).map(([kind, wire]) => [wire, kind]),
) as Partial<Record<CopyKind, CopyKindValue>>

/** A copy kind as a CopyKind enum value. */
export function copyKindToWire(kind: CopyKindValue): CopyKind {
  return COPY_KIND_TO_WIRE[kind]
}

/** A copy kind from the downloader, refused when unset or unknown. */
export function copyKindFromWire(kind: CopyKind): CopyKindValue {
  const value = COPY_KIND_FROM_WIRE[kind]
  if (!value) {
    throw new ConnectError('copy kind is required', Code.InvalidArgument)
  }
  return value
}

/** The planned copies a finish names, each once, in the order sent. */
export function plannedCopiesFromWire(kinds: CopyKind[]): CopyKindValue[] {
  return [...new Set(kinds.map(copyKindFromWire))]
}

/** Whether a skipped copy failed for good, refused when the reason is unset or unknown. */
export function copySkipFailedFromWire(reason: CopySkipReason): boolean {
  if (reason === CopySkipReason.FAILED) return true
  if (reason === CopySkipReason.NO_SPACE) return false
  throw new ConnectError('skip reason is required', Code.InvalidArgument)
}

/** The quality copies a finish names: made now, skipped, and planned for AddCopy later. */
export interface FinishCopies {
  made: { kind: CopyKindValue; objectId: string }[]
  /** Error is the downloader's raw message. */
  skipped: { kind: CopyKindValue; failed: boolean; error: string }[]
  planned: CopyKindValue[]
}

const copyObjectIdSchema = requiredObjectIdSchema('copies.object_id')

/** A finish's copies, refused when a kind appears twice across made, skipped and planned. */
export function finishCopiesFromWire(req: {
  copies: { kind: CopyKind; objectId: string }[]
  skippedCopies: { kind: CopyKind; reason: CopySkipReason; error: string }[]
  plannedCopies: CopyKind[]
}): FinishCopies {
  const copies: FinishCopies = {
    made: req.copies.map((copy) => ({
      kind: copyKindFromWire(copy.kind),
      objectId: parseInput(copyObjectIdSchema, copy.objectId),
    })),
    skipped: req.skippedCopies.map((copy) => ({
      kind: copyKindFromWire(copy.kind),
      failed: copySkipFailedFromWire(copy.reason),
      error: copy.error,
    })),
    planned: plannedCopiesFromWire(req.plannedCopies),
  }
  const kinds = [
    ...copies.made.map((c) => c.kind),
    ...copies.skipped.map((c) => c.kind),
    ...copies.planned,
  ]
  if (new Set(kinds).size !== kinds.length) {
    throw new ConnectError(
      'a copy kind appears more than once in the finish',
      Code.InvalidArgument,
    )
  }
  return copies
}

/** One planned copy as a PlannedCopy message. */
export function plannedCopyToWire(
  copy: PlannedCopy,
): MessageInitShape<typeof PlannedCopySchema> {
  return {
    kind: COPY_KIND_TO_WIRE[copy.kind],
    codec: VIDEO_CODEC_TO_WIRE[copy.codec],
    width: copy.width,
    height: copy.height,
    averageBitrate: BigInt(copy.averageBitrate),
    maxBitrate: BigInt(copy.maxBitrate),
    bufferBits: BigInt(copy.bufferBits),
    toneMap: TONE_MAP_TO_WIRE[copy.toneMap],
  }
}

/** A torrent's swarm as one job reports it. Peer counts are for the whole torrent. */
export interface TorrentSwarmValue {
  piecesDone: number
  piecesTotal: number
  connectedSeeders: number
  activePeers: number
  knownPeers: number
  peersShared: boolean
}

/** Live stats a downloader reports for one job. Speeds are bytes per second. */
export interface DownloadJobStatsValue {
  bytesPerSecond: number
  averageBytesPerSecond: number
  secondsLeft: number | null
  /** Null for HTTPS downloads. */
  swarm: TorrentSwarmValue | null
}

/** How far a job's current conversion step is, as the downloader reports it. */
export interface ConversionProgressValue {
  /** Whole percent of the source converted, 0 to 100. */
  percent: number
  secondsLeft: number | null
}

/** How far a save is through its files, a job's or one of a title in the copy queue. */
export interface SavingProgressValue {
  phase: 'hashing' | 'uploading'
  doneBytes: bigint
  totalBytes: bigint
  bytesPerSecond: number
  secondsLeft: number | null
}

/** How far the quality copy being made at the Copying step is. */
export interface CopyProgressValue {
  kind: CopyKindValue
  /** Whole percent of the copy made, 0 to 100. */
  percent: number
  secondsLeft: number | null
}

/** What one progress report carries live; null parts were not reported. */
export interface LiveJobReport {
  stats: DownloadJobStatsValue | null
  conversion: ConversionProgressValue | null
  copy: CopyProgressValue | null
  saving: SavingProgressValue | null
}

/** How far one file of a title in the copy queue is. */
export interface CopyQueueFileValue {
  /** Null for an upgrade's or re-download's original with its audio. */
  kind: CopyKindValue | null
  state:
    | { case: 'waiting' | 'made' }
    | { case: 'encoding'; percent: number; secondsLeft: number | null }
    | { case: 'saving'; progress: SavingProgressValue }
    /** How long hashing and uploading took. */
    | { case: 'stored'; tookMs: number }
}

/** One title in the downloader's copy queue. */
export interface CopyQueueEntryValue {
  jobId: string
  displayTitle: string
  step: 'waiting' | 'encoding' | 'saving'
  /** Every copy of the title, after the original of an upgrade being saved. */
  files: CopyQueueFileValue[]
}

/** The downloader's own status, reported with every claim poll and progress report. */
export interface DownloaderStatusValue {
  vpnCountry: string
  vpnServer: string
  publicIp: string
  diskTotalBytes: bigint
  diskFreeBytes: bigint
  diskUnwrittenBytes: bigint
  diskFloorBytes: bigint
  slotsInUse: number
  slotCount: number
  conversionsRunning: number
  conversionsWaiting: number
  oldestConversionWaitSeconds: number
  copyQueue: CopyQueueEntryValue[]
}

/** A job's average speed per 5 seconds, oldest first, in bytes per second. */
export interface SpeedHistoryValue {
  bytesPerSecond: number[]
  /** When the newest point's 5 seconds ended; null when there are no points. */
  newestAt: Date | null
}

/** The latest live report and speed history kept for one running job. */
export interface LiveJobStats extends LiveJobReport {
  speedHistory: SpeedHistoryValue
}

// Speeds are kept as numbers, so they must fit one exactly.
function speedSchema(field: string) {
  return z
    .bigint()
    .max(BigInt(Number.MAX_SAFE_INTEGER), { error: `${field} is too large` })
    .transform(Number)
}

const torrentSwarmSchema = z
  .object({
    piecesDone: z.number(),
    piecesTotal: z.number(),
    connectedSeeders: z.number(),
    activePeers: z.number(),
    knownPeers: z.number(),
    peersShared: z.boolean(),
  })
  .refine((s) => s.piecesDone <= s.piecesTotal, {
    error: 'stats.swarm.pieces_done must not exceed pieces_total',
  })

const downloadJobStatsSchema = z.object({
  bytesPerSecond: speedSchema('stats.bytes_per_second'),
  averageBytesPerSecond: speedSchema('stats.average_bytes_per_second'),
  secondsLeft: z.number().nullable(),
  swarm: torrentSwarmSchema.nullable(),
})

/** The job stats on a progress report, or null when the report carries none. */
export function downloadJobStatsFromWire(
  stats: DownloadJobStats | undefined,
): DownloadJobStatsValue | null {
  if (!stats) {
    return null
  }
  const swarm = stats.swarm
  return parseInput(downloadJobStatsSchema, {
    bytesPerSecond: stats.bytesPerSecond,
    averageBytesPerSecond: stats.averageBytesPerSecond,
    secondsLeft: stats.secondsLeft ?? null,
    swarm: swarm
      ? {
          piecesDone: swarm.piecesDone,
          piecesTotal: swarm.piecesTotal,
          connectedSeeders: swarm.connectedSeeders,
          activePeers: swarm.activePeers,
          knownPeers: swarm.knownPeers,
          peersShared: swarm.peersShared,
        }
      : null,
  })
}

const conversionProgressSchema = z.object({
  percent: z
    .number()
    .int()
    .max(100, { error: 'conversion.percent must not exceed 100' }),
  secondsLeft: z.number().nullable(),
})

/** The conversion progress on a progress report, or null when the report carries none. */
export function conversionProgressFromWire(
  conversion: ConversionProgress | undefined,
): ConversionProgressValue | null {
  if (!conversion) {
    return null
  }
  return parseInput(conversionProgressSchema, {
    percent: conversion.percent,
    secondsLeft: conversion.secondsLeft ?? null,
  })
}

const SAVING_PHASE_FROM_WIRE = new Map<
  SavingPhase,
  SavingProgressValue['phase']
>([
  [SavingPhase.HASHING, 'hashing'],
  [SavingPhase.UPLOADING, 'uploading'],
])

const SAVING_PHASE_TO_WIRE: Record<SavingProgressValue['phase'], SavingPhase> =
  { hashing: SavingPhase.HASHING, uploading: SavingPhase.UPLOADING }

const savingProgressSchema = z
  .object({
    phase: z.enum(['hashing', 'uploading'], {
      error: 'saving.phase must be hashing or uploading',
    }),
    doneBytes: nonNegativeBigintSchema,
    totalBytes: nonNegativeBigintSchema,
    bytesPerSecond: speedSchema('saving.bytes_per_second'),
    secondsLeft: z.number().nullable(),
  })
  .refine((s) => s.doneBytes <= s.totalBytes, {
    error: 'saving.done_bytes must not exceed total_bytes',
  })

function parseSavingProgress(saving: SavingProgress): SavingProgressValue {
  return parseInput(savingProgressSchema, {
    phase: SAVING_PHASE_FROM_WIRE.get(saving.phase),
    doneBytes: saving.doneBytes,
    totalBytes: saving.totalBytes,
    bytesPerSecond: saving.bytesPerSecond,
    secondsLeft: saving.secondsLeft ?? null,
  })
}

/** The saving progress on a progress report, or null when the report carries none. */
export function savingProgressFromWire(
  saving: SavingProgress | undefined,
): SavingProgressValue | null {
  return saving ? parseSavingProgress(saving) : null
}

const copyProgressSchema = z.object({
  percent: z
    .number()
    .int()
    .max(100, { error: 'copy.percent must not exceed 100' }),
  secondsLeft: z.number().nullable(),
})

/** The copy progress on a progress report, or null when the report carries none. */
export function copyProgressFromWire(
  copy: CopyProgress | undefined,
): CopyProgressValue | null {
  if (!copy) {
    return null
  }
  return {
    kind: copyKindFromWire(copy.kind),
    ...parseInput(copyProgressSchema, {
      percent: copy.percent,
      secondsLeft: copy.secondsLeft ?? null,
    }),
  }
}

const COPY_QUEUE_STEP_FROM_WIRE = new Map<
  CopyQueueStep,
  CopyQueueEntryValue['step']
>([
  [CopyQueueStep.WAITING, 'waiting'],
  [CopyQueueStep.ENCODING, 'encoding'],
  [CopyQueueStep.SAVING, 'saving'],
])

const COPY_QUEUE_STEP_TO_WIRE: Record<
  CopyQueueEntryValue['step'],
  CopyQueueStep
> = {
  waiting: CopyQueueStep.WAITING,
  encoding: CopyQueueStep.ENCODING,
  saving: CopyQueueStep.SAVING,
}

const copyQueueEntrySchema = z.object({
  step: z.enum(['waiting', 'encoding', 'saving'], {
    error: 'copy_queue.step must be waiting, encoding or saving',
  }),
})

function copyQueueFileStateFromWire({
  state,
}: CopyQueueFile): CopyQueueFileValue['state'] {
  switch (state.case) {
    case 'encoding':
      return {
        case: 'encoding',
        ...parseInput(copyProgressSchema, {
          percent: state.value.percent,
          secondsLeft: state.value.secondsLeft ?? null,
        }),
      }
    case 'made':
      return { case: 'made' }
    case 'saving':
      return { case: 'saving', progress: parseSavingProgress(state.value) }
    case 'storedInMs':
      return { case: 'stored', tookMs: state.value }
    case undefined:
      return { case: 'waiting' }
  }
}

function copyQueueFileFromWire(file: CopyQueueFile): CopyQueueFileValue {
  return {
    kind:
      file.kind === CopyKind.UNSPECIFIED ? null : copyKindFromWire(file.kind),
    state: copyQueueFileStateFromWire(file),
  }
}

/** One title in the copy queue, under the display title of the job that brought its file. */
export function copyQueueEntryFromWire(
  entry: CopyQueueEntry,
  displayTitle: string,
): CopyQueueEntryValue {
  return {
    jobId: entry.jobId,
    displayTitle,
    files: entry.files.map(copyQueueFileFromWire),
    ...parseInput(copyQueueEntrySchema, {
      step: COPY_QUEUE_STEP_FROM_WIRE.get(entry.step),
    }),
  }
}

/**
 * The downloader status on a claim poll or progress report, or null when it carries none. The
 * caller converts its copy queue, whose titles come from the database.
 */
export function downloaderStatusFromWire(
  status: DownloaderStatus | undefined,
  copyQueue: CopyQueueEntryValue[],
): DownloaderStatusValue | null {
  if (!status) {
    return null
  }
  return {
    vpnCountry: status.vpnCountry,
    vpnServer: status.vpnServer,
    publicIp: status.publicIp,
    diskTotalBytes: status.diskTotalBytes,
    diskFreeBytes: status.diskFreeBytes,
    diskUnwrittenBytes: status.diskUnwrittenBytes,
    diskFloorBytes: status.diskFloorBytes,
    slotsInUse: status.slotsInUse,
    slotCount: status.slotCount,
    conversionsRunning: status.conversionsRunning,
    conversionsWaiting: status.conversionsWaiting,
    oldestConversionWaitSeconds: status.oldestConversionWaitSeconds,
    copyQueue,
  }
}

export function speedHistoryToWire(
  history: SpeedHistoryValue,
): MessageInitShape<typeof SpeedHistorySchema> {
  return {
    bytesPerSecond: history.bytesPerSecond.map((s) => BigInt(s)),
    newestAt: history.newestAt
      ? timestampFromDate(history.newestAt)
      : undefined,
  }
}

/** A job's stats as a DownloadJobStats message, for Super-Admins only. */
export function downloadJobStatsToWire(
  stats: DownloadJobStatsValue,
): MessageInitShape<typeof DownloadJobStatsSchema> {
  return {
    bytesPerSecond: BigInt(stats.bytesPerSecond),
    averageBytesPerSecond: BigInt(stats.averageBytesPerSecond),
    secondsLeft: stats.secondsLeft ?? undefined,
    swarm: stats.swarm ?? undefined,
  }
}

/** A job's conversion progress as a ConversionProgress message, for Super-Admins only. */
export function conversionProgressToWire(
  conversion: ConversionProgressValue,
): MessageInitShape<typeof ConversionProgressSchema> {
  return {
    percent: conversion.percent,
    secondsLeft: conversion.secondsLeft ?? undefined,
  }
}

/** A job's saving progress as a SavingProgress message, for Super-Admins only. */
export function savingProgressToWire(
  saving: SavingProgressValue,
): MessageInitShape<typeof SavingProgressSchema> {
  return {
    phase: SAVING_PHASE_TO_WIRE[saving.phase],
    doneBytes: saving.doneBytes,
    totalBytes: saving.totalBytes,
    bytesPerSecond: BigInt(saving.bytesPerSecond),
    secondsLeft: saving.secondsLeft ?? undefined,
  }
}

/** A job's copy progress as a CopyProgress message, for Super-Admins only. */
export function copyProgressToWire(
  copy: CopyProgressValue,
): MessageInitShape<typeof CopyProgressSchema> {
  return {
    kind: COPY_KIND_TO_WIRE[copy.kind],
    percent: copy.percent,
    secondsLeft: copy.secondsLeft ?? undefined,
  }
}

function copyQueueFileStateToWire(
  state: CopyQueueFileValue['state'],
): MessageInitShape<typeof CopyQueueFileSchema>['state'] {
  switch (state.case) {
    case 'encoding':
      return {
        case: 'encoding',
        value: {
          percent: state.percent,
          secondsLeft: state.secondsLeft ?? undefined,
        },
      }
    case 'made':
      return { case: 'made', value: {} }
    case 'saving':
      return { case: 'saving', value: savingProgressToWire(state.progress) }
    case 'stored':
      return { case: 'storedInMs', value: state.tookMs }
    case 'waiting':
      return undefined
  }
}

function copyQueueFileToWire(
  file: CopyQueueFileValue,
): MessageInitShape<typeof CopyQueueFileSchema> {
  return {
    kind: file.kind ? copyKindToWire(file.kind) : undefined,
    state: copyQueueFileStateToWire(file.state),
  }
}

function copyQueueEntryToWire(
  entry: CopyQueueEntryValue,
): MessageInitShape<typeof CopyQueueEntrySchema> {
  return {
    jobId: entry.jobId,
    displayTitle: entry.displayTitle,
    step: COPY_QUEUE_STEP_TO_WIRE[entry.step],
    files: entry.files.map(copyQueueFileToWire),
  }
}

/** The downloader's status as a DownloaderStatus message, for Super-Admins only. */
export function downloaderStatusToWire(
  status: DownloaderStatusValue,
): MessageInitShape<typeof DownloaderStatusSchema> {
  return { ...status, copyQueue: status.copyQueue.map(copyQueueEntryToWire) }
}

/** Every running job's live stats plus the downloader's status, for Super-Admins only. */
export function downloadStatsToWire(
  jobs: readonly ({ jobId: string } & LiveJobStats)[],
  downloader: DownloaderStatusValue | null,
): MessageInitShape<typeof WatchDownloadStatsResponseSchema> {
  return {
    jobs: jobs.map((job) => ({
      jobId: job.jobId,
      stats: job.stats ? downloadJobStatsToWire(job.stats) : undefined,
      speedHistory: speedHistoryToWire(job.speedHistory),
      conversion: job.conversion
        ? conversionProgressToWire(job.conversion)
        : undefined,
      copy: job.copy ? copyProgressToWire(job.copy) : undefined,
      saving: job.saving ? savingProgressToWire(job.saving) : undefined,
    })),
    downloader: downloader ? downloaderStatusToWire(downloader) : undefined,
  }
}

/**
 * A title's live stats as a viewer sees them, from the newest job the viewer asked for. Place in
 * line shows only while queued and live speed only while downloading. Swarm, VPN, and disk detail
 * never reach this message; peers count only as connected sources, and an HTTPS link counts as one.
 */
export function titleDownloadStatsToWire(
  target: DownloadTarget,
  job: DownloadJobRow | undefined,
  live: LiveJobStats | null,
  placeInLine: number | null,
): MessageInitShape<typeof TitleDownloadStatsSchema> {
  // Conversion progress never reaches viewers, who see the plain Finishing up step.
  const stats = job?.status === 'downloading' ? live?.stats : null
  return {
    target: downloadTargetToWire(target),
    step: job ? viewerStepFor(job) : ViewerStep.UNSPECIFIED,
    percent: job ? viewerPercentFor(job) : undefined,
    placeInLine:
      job?.status === 'queued' ? (placeInLine ?? undefined) : undefined,
    live:
      live && stats
        ? {
            bytesPerSecond: BigInt(stats.bytesPerSecond),
            secondsLeft: stats.secondsLeft ?? undefined,
            connectedSources: stats.swarm?.activePeers ?? 1,
            speedHistory: speedHistoryToWire(live.speedHistory),
          }
        : undefined,
  }
}

/**
 * What a finish uploaded besides its HLS pieces: the whole MP4, null for a file stored only as
 * HLS, and the name to show, null to use the MP4's stored filename.
 */
export interface FinishedUpload {
  objectId: string | null
  filename: string | null
}

const finishFilenameSchema = optionalFilenameSchema('filename')

/**
 * The MP4 and filename a finish reports. A file with no MP4 plays only over HLS, so it needs
 * the HLS video and an audio track stored on its own, and has no stored filename to fall back
 * on.
 */
export function finishedUploadFromWire(
  objectId: string | null,
  rawFilename: string,
  audio: DownloadedAudio,
): FinishedUpload {
  const filename = parseInput(finishFilenameSchema, rawFilename) || null
  if (objectId === null && audio.hlsVideoObjectId === null) {
    throw new ConnectError(
      'a finish needs object_id or hls_video_object_id',
      Code.InvalidArgument,
    )
  }
  // With an HLS video every track carries its own audio copy, so any track is enough.
  if (objectId === null && audio.tracks.length === 0) {
    throw new ConnectError(
      'a finish with no object_id needs an audio track',
      Code.InvalidArgument,
    )
  }
  if (objectId === null && filename === null) {
    throw new ConnectError(
      'filename is required when object_id is empty',
      Code.InvalidArgument,
    )
  }
  return { objectId, filename }
}

/** A finished download's audio tracks and the object ID of its HLS video copy, when it has one. */
export interface DownloadedAudio {
  hlsVideoObjectId: string | null
  tracks: NewAudioTrack[]
}

const downloadedAudioTrackSchema = z.object({
  streamIndex: nonNegativeIntSchema('audio_tracks.stream_index'),
  channels: positiveIntSchema('audio_tracks.channels'),
  objectId: z.union([
    z.literal(''),
    requiredObjectIdSchema('audio_tracks.object_id'),
  ]),
  aacFallbackObjectId: z.union([
    z.literal(''),
    requiredObjectIdSchema('audio_tracks.aac_fallback_object_id'),
  ]),
})

/**
 * The audio tracks a downloader reports on finish. Every track has an HLS audio copy exactly
 * when the file has an HLS video copy, which a file with no audio has alone. A track's AAC
 * fallback comes only with its HLS audio copy.
 */
export function downloadedAudioFromWire(req: {
  audioTracks: DownloadedAudioTrack[]
  hlsVideoObjectId: string
}): DownloadedAudio {
  const hlsVideoObjectId = req.hlsVideoObjectId.trim()
    ? parseInput(
        requiredObjectIdSchema('hls_video_object_id'),
        req.hlsVideoObjectId,
      )
    : null
  const seen = new Set<number>()
  const seenObjects = new Set<string>()
  const tracks = req.audioTracks.map((track): NewAudioTrack => {
    const parsed = parseInput(downloadedAudioTrackSchema, track)
    if (seen.has(parsed.streamIndex)) {
      throw new ConnectError(
        'duplicate audio track stream_index',
        Code.InvalidArgument,
      )
    }
    seen.add(parsed.streamIndex)
    if ((parsed.objectId !== '') !== (hlsVideoObjectId !== null)) {
      throw new ConnectError(
        'every audio track needs an object_id exactly when hls_video_object_id is set',
        Code.InvalidArgument,
      )
    }
    if (parsed.aacFallbackObjectId !== '' && parsed.objectId === '') {
      throw new ConnectError(
        'an audio track needs an object_id to have an aac_fallback_object_id',
        Code.InvalidArgument,
      )
    }
    for (const id of [parsed.objectId, parsed.aacFallbackObjectId]) {
      if (id !== '' && (seenObjects.has(id) || id === hlsVideoObjectId)) {
        throw new ConnectError(
          'every audio object_id and aac_fallback_object_id must be its own object',
          Code.InvalidArgument,
        )
      }
      seenObjects.add(id)
    }
    return {
      streamIndex: parsed.streamIndex,
      language: normalizeLanguageCode(track.language),
      label: track.label.trim(),
      codec: track.codec.trim(),
      channels: parsed.channels,
      isDefault: track.isDefault,
      objectId: parsed.objectId || null,
      aacFallbackObjectId: parsed.aacFallbackObjectId || null,
    }
  })
  return { hlsVideoObjectId, tracks }
}
