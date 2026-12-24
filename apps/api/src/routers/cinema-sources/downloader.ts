import {
  fromJson,
  type JsonValue,
  type MessageInitShape,
} from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  DownloadFailureKind,
  type ConversionProgress,
  type CopyProgress,
  type CopyQueueEntry,
  type DownloaderStatus,
  type DownloadJobStats,
  type SavingProgress,
  type TorrentFileChoiceSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { signUploadTicket } from '#/auth/tickets.js'
import { createAudioTracks } from '#/data/cinema/audio/create-audio-tracks.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import { DOWNLOAD_JOB_EVENT_SCHEMAS } from '#/data/cinema/download-job-event/constants.js'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import {
  getDownloadJobEvents,
  getFinishedMediaFileId,
  getLatestCopyStartedKind,
} from '#/data/cinema/download-job-event/get-download-job-event.js'
import type {
  DownloadJobEventItem,
  NewDownloadJobEvent,
} from '#/data/cinema/download-job-event/types.js'
import { COPY_STEPS } from '#/data/cinema/download-job/constants.js'
import {
  getDownloadJobById,
  getLeasedDownloadJobForUpdate,
} from '#/data/cinema/download-job/get-download-job-by-id.js'
import { getDownloadJobEstimateBytes } from '#/data/cinema/download-job/get-download-job-in-flight-bytes.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { lockTorrentChoice } from '#/data/cinema/download-job/get-fetching-download-jobs.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobLease,
  DownloadJobRow,
  DownloadStepValue,
} from '#/data/cinema/download-job/types.js'
import {
  addLeasedDownloadJobCopyTicketBytes,
  claimQueuedDownloadJob,
  clearQueuedSiblingCandidates,
  endQueuedDownloadJobForStorage,
  holdQueuedDownloadJobForStorage,
  lockNextQueuedDownloadJob,
  releaseLeasedDownloadJob,
  updateLeasedDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import { createMediaFile } from '#/data/cinema/media-file/create-media-file.js'
import {
  getMediaFileById,
  getOriginalMediaFileByTarget,
} from '#/data/cinema/media-file/get-media-file.js'
import type {
  CopyKindValue,
  MediaFileQuality,
  MediaFileRow,
  QualityPresetValue,
} from '#/data/cinema/media-file/types.js'
import {
  linkMediaFileToTarget,
  lockMediaFileById,
  setMediaFileCopyKinds,
} from '#/data/cinema/media-file/update-media-file.js'
import { createPendingReleases } from '#/data/cinema/pending-release/create-pending-release.js'
import { movePlaybackEvents } from '#/data/cinema/playback-event/update-playback-event.js'
import type { ReleaseHistoryTarget } from '#/data/cinema/release-history/types.js'
import {
  recordReleaseFailure,
  recordReleaseSuccess,
} from '#/data/cinema/release-history/upsert-release-history.js'
import { moveManualSubtitleTracks } from '#/data/cinema/subtitle/update-subtitle.js'
import { audioTitleOf } from '#/data/cinema/title-audio/audio-title.js'
import { getTitleAudio } from '#/data/cinema/title-audio/get-title-audio.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { getVideoVariantByObjectId } from '#/data/cinema/video-variant/get-video-variant.js'
import { isPostgresNotReady } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import { requireSuperAdmin } from '#/guards.js'
import { INFO_HASH_RE } from '#/lib/addons/constants.js'
import { isHigherPreset, type AddonPackScope } from '#/lib/addons/index.js'
import { MEDIA_CONTAINER_HEAD_BYTES } from '#/lib/constants.js'
import { log } from '#/lib/logger.js'
import { detectMediaContainer } from '#/lib/media-container.js'
import type { StoredObject } from '#/lib/storage-gateway.js'
import {
  nonNegativeBigintSchema,
  nonNegativeIntSchema,
  parseInput,
  requiredObjectIdSchema,
  requiredSha256Schema,
  requiredUuidSchema,
} from '#/lib/validation.js'
import { unsupportedMediaFormatError } from '#/routers/cinema/convert.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import {
  copyEstimateBytes,
  fetchCatalogTarget,
  planCopies,
  resolveTmdb,
  upsertCatalogTarget,
} from '#/services/cinema-library/index.js'
import {
  failDownloadAttempt,
  getBusyTorrents,
  isTorrentCandidate,
  liveDownloadStats,
  loadQualitySettings,
  meetsPreset,
  MISSING_AUDIO_MIN_PRESET,
  recordMissingAudio,
  releaseHistoryTarget,
} from '#/services/cinema-sources/index.js'
import {
  APP_NAMESPACE,
  checkDownloadUploadFits,
  claimServerObject,
  deleteUnclaimedObject,
  getDownloadRefusal,
  getLateCommitError,
  readCachedDisk,
} from '#/services/quotas/index.js'
import { downloaderContact } from '#/services/status/index.js'
import { z } from 'zod'

import {
  DOWNLOAD_LEASE_MS,
  FINISH_RETRY_CODES,
  MAX_DOWNLOAD_ATTEMPTS,
  MAX_DOWNLOAD_ERROR_LENGTH,
  PENDING_COPIES_MS,
  RACE_CANDIDATE_COUNT,
  REDOWNLOAD_RUNTIME_TOLERANCE_MS,
  REPLACED_COPY_RELEASE_DELAY_MS,
  STORAGE_WAIT_LIMIT_MS,
  STORAGE_WAIT_RETRY_MS,
  STORED_FILE_GONE_ERROR,
} from './constants.js'
import {
  conversionProgressFromWire,
  copyFileGoneError,
  copyKindFromWire,
  copyKindToWire,
  copyNotPendingError,
  copyProgressFromWire,
  copyQueueEntryFromWire,
  copySkipFailedFromWire,
  downloadedAudioFromWire,
  downloaderStatusFromWire,
  downloadJobStatsFromWire,
  downloadStepFromWire,
  downloadStepToWire,
  downloadTaskToWire,
  finishCopiesFromWire,
  finishedUploadFromWire,
  notRelayJobError,
  plannedCopyToWire,
  probedVideoFromWire,
  raceCandidates,
  savingProgressFromWire,
  serviceUnavailableError,
  staleLeaseError,
  storedQualityFromWire,
  type CopyQueueEntryValue,
  type DownloadedAudio,
  type FinishCopies,
  type FinishedUpload,
  type LiveJobReport,
} from './convert.js'
import { claimedTask, recordRaceWinner } from './race.js'
import {
  audioRefusal,
  lackedAudio,
  missingAudioRefusal,
  wantedAudio,
  type WantedAudio,
} from './replacement-audio.js'

const leaseSchema = z.object({
  jobId: requiredUuidSchema('job_id'),
  leaseToken: requiredUuidSchema('lease_token'),
})
const objectIdSchema = requiredObjectIdSchema('object_id')
const candidateIndexSchema = nonNegativeIntSchema('candidate_index')
const positiveSizeSchema = nonNegativeBigintSchema.min(1n, {
  error: 'size_bytes must be positive',
})
const manifestHashSchema = requiredSha256Schema('manifest_hash')

// Bad stats, conversion, copy or saving progress, or copy queue entries, are dropped, never
// refused, so a bug in them cannot cost a job its lease.
function dropBad<T>(jobId: string, what: string, parse: () => T): T | null {
  try {
    return parse()
  } catch (err) {
    log().warn({ err, jobId }, `dropped bad ${what}`)
    return null
  }
}

function liveReportFrom(req: {
  jobId: string
  stats?: DownloadJobStats
  conversion?: ConversionProgress
  copy?: CopyProgress
  saving?: SavingProgress
}): LiveJobReport | null {
  const stats = dropBad(req.jobId, 'download stats', () =>
    downloadJobStatsFromWire(req.stats),
  )
  const conversion = dropBad(req.jobId, 'conversion progress', () =>
    conversionProgressFromWire(req.conversion),
  )
  const copy = dropBad(req.jobId, 'copy progress', () =>
    copyProgressFromWire(req.copy),
  )
  const saving = dropBad(req.jobId, 'saving progress', () =>
    savingProgressFromWire(req.saving),
  )
  return stats || conversion || copy || saving
    ? { stats, conversion, copy, saving }
    : null
}

// Titles of the jobs in the last reported copy queue, since a status arrives every second.
let copyQueueTitles = new Map<string, string>()

/** The copy queue with each job's title, without bad entries and jobs this API does not know. */
async function copyQueueFrom(
  ctx: ModuleContext,
  entries: CopyQueueEntry[],
): Promise<CopyQueueEntryValue[]> {
  const known = copyQueueTitles
  const titles = new Map<string, string>()
  const queue: CopyQueueEntryValue[] = []
  for (const entry of entries) {
    const title =
      known.get(entry.jobId) ??
      (await getDownloadJobById(ctx.db, entry.jobId))?.displayTitle
    if (title === undefined) {
      continue
    }
    titles.set(entry.jobId, title)
    const value = dropBad(entry.jobId, 'copy queue entry', () =>
      copyQueueEntryFromWire(entry, title),
    )
    if (value) {
      queue.push(value)
    }
  }
  copyQueueTitles = titles
  return queue
}

async function recordDownloaderStatus(
  ctx: ModuleContext,
  status: DownloaderStatus | undefined,
): Promise<void> {
  const copyQueue = await copyQueueFrom(ctx, status?.copyQueue ?? [])
  const value = downloaderStatusFromWire(status, copyQueue)
  if (value) {
    liveDownloadStats.recordDownloader(value)
  }
}

function leaseFrom(req: {
  jobId: string
  leaseToken: string
}): DownloadJobLease {
  return parseInput(leaseSchema, {
    jobId: req.jobId,
    leaseToken: req.leaseToken,
  })
}

// The job a lease names, read without a lock. Fails NotFound for no such job and with the stale
// lease error once the job left downloading or another lease took it.
async function getLeasedJob(
  ctx: ModuleContext,
  lease: DownloadJobLease,
): Promise<DownloadJobRow> {
  const job = await getDownloadJobById(ctx.db, lease.jobId)
  if (!job) {
    throw new ConnectError('no such download job', Code.NotFound)
  }
  if (job.status !== 'downloading' || job.leaseToken !== lease.leaseToken) {
    throw staleLeaseError()
  }
  return job
}

/**
 * The ID of the file a finished job stored, for the copy calls made under the lease it finished
 * with, or null when it stored none or the file was removed or replaced since. Fails NotFound
 * for no such job and with the stale lease error for a job not finished under that lease.
 */
async function getFinishedJobFileId(
  ctx: ModuleContext,
  lease: DownloadJobLease,
): Promise<string | null> {
  const job = await getDownloadJobById(ctx.db, lease.jobId)
  if (!job) {
    throw new ConnectError('no such download job', Code.NotFound)
  }
  if (job.status !== 'ready' || job.leaseToken !== lease.leaseToken) {
    throw staleLeaseError()
  }
  return job.mediaFileId
}

/**
 * The room a copy AddCopy will add still holds, under the lease a finished job ended with.
 * Fails once the file is gone or no longer waits for that copy.
 */
async function pendingCopyEstimateBytes(
  ctx: ModuleContext,
  lease: DownloadJobLease,
  kind: CopyKindValue,
): Promise<bigint> {
  const mediaFileId = await getFinishedJobFileId(ctx, lease)
  const file = mediaFileId
    ? (await getMediaFileById(ctx.db, mediaFileId))?.file
    : null
  if (!file) {
    throw copyFileGoneError()
  }
  if (!file.pendingCopyKinds.includes(kind)) {
    throw copyNotPendingError()
  }
  // A copy past its deadline no longer holds room.
  const holdsRoom =
    file.pendingCopiesUntil !== null && file.pendingCopiesUntil > new Date()
  return holdsRoom ? copyEstimateBytes(kind, file.durationMs) : 0n
}

/** A downloader's error message, trimmed to what a job keeps, or the fallback when empty. */
function downloaderError(raw: string, fallback: string): string {
  return raw.trim().slice(0, MAX_DOWNLOAD_ERROR_LENGTH) || fallback
}

async function deleteUnclaimedObjects(
  ctx: ModuleContext,
  objectIds: string[],
): Promise<void> {
  for (const id of new Set(objectIds)) {
    await deleteUnclaimedObject(ctx, id)
  }
}

function leaseExpiry(): Date {
  return new Date(Date.now() + DOWNLOAD_LEASE_MS)
}

/**
 * The file choice with the index of the candidate it belongs to. The downloader knows the index
 * only after a race and sends 0 otherwise, so any other attempt uses the job's current one.
 * Races only start at the first attempt.
 */
function fileChoiceWithIndex(
  job: DownloadJobRow,
  choice: MessageInitShape<typeof TorrentFileChoiceSchema>,
): MessageInitShape<typeof TorrentFileChoiceSchema> {
  const raced = job.raceWinner !== null && job.attempts === 0
  return raced ? choice : { ...choice, candidateIndex: job.attempts }
}

/**
 * Events for a progress report: a new step, a copy started, a stall starting or ending, and a
 * file choice.
 */
function progressEvents(
  job: DownloadJobRow,
  report: {
    step: DownloadStepValue | null
    copyStarted: CopyKindValue | null
    stalled: boolean
    fileChoice?: MessageInitShape<typeof TorrentFileChoiceSchema>
  },
): NewDownloadJobEvent[] {
  const jobId = job.id
  const events: NewDownloadJobEvent[] = []
  if (report.step !== null && report.step !== job.downloaderStep) {
    events.push({
      jobId,
      kind: 'step_changed',
      details: { step: downloadStepToWire(report.step) },
    })
  }
  if (report.copyStarted !== null) {
    events.push({
      jobId,
      kind: 'copy_started',
      details: { kind: copyKindToWire(report.copyStarted) },
    })
  }
  if (report.stalled && job.stalledAt === null) {
    events.push({ jobId, kind: 'stall_started', details: {} })
  } else if (!report.stalled && job.stalledAt !== null) {
    events.push({ jobId, kind: 'stall_ended', details: {} })
  }
  if (report.fileChoice) {
    events.push({
      jobId,
      kind: 'file_chosen',
      details: { choice: fileChoiceWithIndex(job, report.fileChoice) },
    })
  }
  return events
}

/** The committed object and its container, or an error that tells the downloader to fail it. */
async function inspectObject(
  ctx: ModuleContext,
  objectId: string,
): Promise<{ stored: StoredObject; container: 'mp4' | 'mov' }> {
  const [stored, head] = await Promise.all([
    ctx.gateway.stat(objectId),
    ctx.gateway.readHead(objectId, MEDIA_CONTAINER_HEAD_BYTES),
  ])
  if (!stored || !head) {
    throw new ConnectError(
      'object not found on the Storage Gateway',
      Code.NotFound,
    )
  }
  if (stored.namespace !== APP_NAMESPACE.cinema) {
    throw new ConnectError(
      "object is in another app's namespace",
      Code.InvalidArgument,
    )
  }
  const late = getLateCommitError(stored)
  if (late) {
    throw late
  }
  const detected = detectMediaContainer(head)
  if (!detected.ok) {
    throw unsupportedMediaFormatError(detected.detectedFormat)
  }
  return { stored, container: detected.container }
}

/** The object IDs of a download's HLS video and audio copies and fallbacks, empty when it has none. */
function hlsCopyObjectIds(audio: DownloadedAudio): string[] {
  return [
    audio.hlsVideoObjectId,
    ...audio.tracks.flatMap((track) => [
      track.objectId ?? null,
      track.aacFallbackObjectId ?? null,
    ]),
  ].filter((id) => id !== null)
}

/** A stored HLS copy. Playback reads MP4 fragments, so any other container is refused. */
async function inspectHlsCopy(
  ctx: ModuleContext,
  objectId: string,
): Promise<StoredObject> {
  const { stored, container } = await inspectObject(ctx, objectId)
  if (container !== 'mp4') {
    throw new ConnectError('HLS copies must be MP4 files', Code.InvalidArgument)
  }
  return stored
}

/**
 * A finish replaces the title's file only when that file was downloaded, so it has a recorded
 * quality, and the new copy climbs to a higher preset, as an upgrade job's copy always does.
 * Hand uploads are never replaced.
 */
function replacesStoredCopy(
  current: MediaFileRow,
  quality: MediaFileQuality,
): boolean {
  const from = current.matchedPreset
  const to = quality.matchedPreset
  if (from === null || to === 'play_now') {
    return false
  }
  return from === 'play_now' || isHigherPreset(to, from)
}

/** Why a finished file's audio may not replace the title's stored copy, or null when it may. */
async function storedAudioRefusal(
  tx: DbOrTx,
  job: DownloadJobRow,
  wanted: WantedAudio,
  current: MediaFileRow,
  audio: DownloadedAudio,
): Promise<string | null> {
  const stored = await listAudioTracksByMediaFileId(tx, current.id)
  return job.redownloadReason === 'missing_audio'
    ? missingAudioRefusal(
        wanted,
        stored,
        audio.tracks,
        job.tmdbSeriesId !== null,
      )
    : audioRefusal(wanted, stored, audio.tracks)
}

/**
 * Remembers the wanted languages a finished file lacks, so its release is not fetched for them.
 * An untagged track may be one of them, so those of a file that is kept are not judged.
 */
async function recordLackedAudio(
  tx: DbOrTx,
  job: DownloadJobRow,
  wanted: WantedAudio,
  audio: DownloadedAudio,
  refused: boolean,
): Promise<void> {
  const { languages, untagged } = lackedAudio(wanted, audio.tracks)
  if (refused || !untagged) {
    await recordMissingAudio(tx, job, languages, {
      dropFromSiblings: refused && job.redownloadReason === 'missing_audio',
    })
  }
}

function minutes(ms: bigint): string {
  return `${Math.round(Number(ms) / 60_000)} min`
}

/**
 * Why a re-download's copy may not replace the stored file, or null when it may. It must probe
 * at the target preset or better, and run within 2 minutes of the stored file. A hand upload has
 * no stored runtime, so only its preset is checked.
 */
function redownloadRefusal(
  current: MediaFileRow,
  target: QualityPresetValue,
  quality: MediaFileQuality,
): string | null {
  if (!meetsPreset(quality.matchedPreset, target)) {
    return `re-download probed at ${quality.matchedPreset}, below its target ${target}`
  }
  if (current.durationMs !== null) {
    const diff = quality.durationMs - current.durationMs
    if ((diff < 0n ? -diff : diff) > BigInt(REDOWNLOAD_RUNTIME_TOLERANCE_MS)) {
      return `re-download runs ${minutes(quality.durationMs)}, the stored file ${minutes(current.durationMs)}`
    }
  }
  return null
}

/** The FinishDownloadJob error for a re-download that ended with nothing stored. */
function redownloadEndedError(reason: string): ConnectError {
  return new ConnectError(
    `the re-download ended: ${reason}`,
    Code.FailedPrecondition,
  )
}

const VIDEO_FILE_RE = /\.(?:mkv|mp4|m4v|avi|webm|m2?ts|mov|wmv)$/i
const SAMPLE_FILE_RE = /(?:^|[/._\s-])sample(?:[/._\s-]|$)/i

// Counts stalls and confirms multi-file pack membership from the winning attempt's events.
function inspectWinningAttemptEvents(
  events: DownloadJobEventItem[],
  isEpisode: boolean,
  initialPackScope: AddonPackScope | null,
): { stallCount: number; packScope: AddonPackScope | null } {
  let startIndex = 0
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.event.kind === 'attempt_started') {
      startIndex = i
      break
    }
  }
  const attemptEvents = events.slice(startIndex)

  let stallCount = 0
  let latestFileChosen: DownloadJobEventItem | null = null
  for (const item of attemptEvents) {
    if (item.event.kind === 'stall_started') {
      stallCount += 1
    } else if (item.event.kind === 'file_chosen') {
      latestFileChosen = item
    }
  }

  let packScope = initialPackScope
  if (isEpisode && latestFileChosen) {
    const parsed = fromJson(
      DOWNLOAD_JOB_EVENT_SCHEMAS.file_chosen,
      latestFileChosen.event.details as JsonValue,
    )
    const videoFiles = (parsed.choice?.files ?? []).filter(
      (f) => VIDEO_FILE_RE.test(f.path) && !SAMPLE_FILE_RE.test(f.path),
    )
    if (videoFiles.length > 1 && packScope !== 'series') {
      packScope = 'season'
    } else if (videoFiles.length === 1) {
      packScope = 'episode'
    }
  }

  return { stallCount, packScope }
}

async function recordFinishedRelease(
  tx: DbOrTx,
  job: DownloadJobRow,
  quality: MediaFileQuality,
  container: 'mp4' | 'mov',
): Promise<void> {
  const candidate = job.candidates?.[job.attempts]
  if (!isTorrentCandidate(candidate)) {
    return
  }
  const events = await getDownloadJobEvents(tx, job.id)
  const { stallCount, packScope } = inspectWinningAttemptEvents(
    events,
    job.tmdbSeriesId !== null,
    candidate.packScope ?? null,
  )
  await recordReleaseSuccess(tx, {
    target: releaseHistoryTarget(job, packScope),
    infoHash: candidate.infoHash,
    stallCount,
    sourceId: candidate.sourceId,
    trackers: candidate.trackers,
    packScope,
    matchedPreset: quality.matchedPreset,
    videoCodec: quality.videoCodec,
    container,
    releaseType: candidate.releaseType ?? null,
    releaseGroup: candidate.releaseGroup ?? null,
    bingeGroup: candidate.bingeGroup ?? null,
  })
}

/** How a finish ended: the file it stored or kept, or why a re-download ended unavailable. */
type FinishOutcome =
  | { kind: 'stored'; mediaFileId: string; duplicate: boolean }
  | { kind: 'redownload_ended'; reason: string }

/**
 * Adds the uploaded file to the library for the leased job's title and marks the job ready, all
 * in one transaction. When the title already has a file the new copy either replaces it, with
 * the old copy's objects held until its links expire, or is a duplicate: the job then ends with
 * no file and the caller releases the upload. A better copy in the wrong language is a duplicate
 * too. A re-download never ends as a duplicate: a copy that misses its target is refused so the
 * next candidate is tried. One in the wrong language ends the job unavailable instead, since a
 * refusal marks the release bad for other episodes too, and so does a title whose file is gone.
 */
async function finishJob(
  ctx: ModuleContext,
  lease: DownloadJobLease,
  upload: FinishedUpload,
  quality: MediaFileQuality,
  audio: DownloadedAudio,
  ruleVersion: number | null,
  copies: FinishCopies,
): Promise<FinishOutcome> {
  const job = await getLeasedJob(ctx, lease)
  const mp4 = upload.objectId ? await inspectObject(ctx, upload.objectId) : null
  // HLS copies are always MP4, so a file without its own MP4 takes that container.
  const container = mp4?.container ?? 'mp4'
  const filename = upload.filename ?? mp4?.stored.filename ?? ''
  const hlsCopies = await Promise.all(
    hlsCopyObjectIds(audio).map((id) => inspectHlsCopy(ctx, id)),
  )
  const qualityCopies = await Promise.all(
    copies.made.map((copy) => inspectHlsCopy(ctx, copy.objectId)),
  )
  const fetched = await fetchCatalogTarget(
    resolveTmdb(ctx),
    downloadJobTarget(job),
  )

  return ctx.db.transaction(async (tx) => {
    const locked = await getLeasedDownloadJobForUpdate(tx, lease)
    if (!locked) {
      throw staleLeaseError()
    }
    const finished = (mediaFileId: string) =>
      createDownloadJobEvents(tx, [
        {
          jobId: locked.id,
          kind: 'finished',
          details: { candidateIndex: locked.attempts, mediaFileId },
        },
      ])
    const target = await upsertCatalogTarget(tx, fetched)
    const existing = await getOriginalMediaFileByTarget(
      tx,
      target.kind === 'movie'
        ? { kind: 'movie', id: target.movieId }
        : { kind: 'episode', id: target.episodeId },
    )
    const current = existing.status === 'ok' ? existing.source.file : null
    // The title's language now, since it may have changed after the job was queued.
    const saved = await getTitleAudio(
      tx,
      audioTitleOf(downloadJobTarget(locked)),
    )
    const wanted = wantedAudio(saved?.language ?? null, locked.originalLanguage)
    const wrongAudio = current
      ? await storedAudioRefusal(tx, locked, wanted, current, audio)
      : null
    await recordLackedAudio(tx, locked, wanted, audio, wrongAudio !== null)
    if (locked.kind === 'redownload') {
      const end = async (error: string) => {
        await updateLeasedDownloadJob(tx, lease, {
          status: 'unavailable',
          mediaFileId: null,
          error,
        })
        await createDownloadJobEvents(tx, [
          { jobId: locked.id, kind: 'unavailable', details: { error } },
        ])
        return { kind: 'redownload_ended' as const, reason: error }
      }
      if (!current) {
        return end(STORED_FILE_GONE_ERROR)
      }
      // A hand upload has no preset, so it aims at the library's upgrade preset.
      const target =
        locked.redownloadReason === 'missing_audio'
          ? MISSING_AUDIO_MIN_PRESET
          : (current.matchedPreset ??
            (await loadQualitySettings(tx)).upgradePreset)
      const refusal = redownloadRefusal(current, target, quality)
      if (refusal) {
        // The downloader fails this candidate and moves to the next one.
        throw new ConnectError(refusal, Code.InvalidArgument)
      }
      if (wrongAudio !== null) {
        return end(wrongAudio)
      }
    } else if (
      current &&
      (wrongAudio !== null || !replacesStoredCopy(current, quality))
    ) {
      // The job keeps no file link, so a file it did not download never counts as downloaded.
      await updateLeasedDownloadJob(tx, lease, {
        status: 'ready',
        mediaFileId: null,
        error: null,
      })
      await finished(current.id)
      if (wrongAudio === null) {
        await recordFinishedRelease(tx, locked, quality, container)
      } else {
        // Not marked good, or ranking would prefer the same release at the next check.
        log().info(
          { jobId: locked.id, mediaFileId: current.id, reason: wrongAudio },
          'kept the stored copy for its audio',
        )
      }
      return {
        kind: 'stored' as const,
        mediaFileId: current.id,
        duplicate: true,
      }
    }

    for (const claimed of [
      ...(mp4 ? [mp4.stored] : []),
      ...hlsCopies,
      ...qualityCopies,
    ]) {
      await claimServerObject(tx, {
        app: 'cinema',
        objectId: claimed.id,
        bytes: claimed.sizeBytes,
      })
    }
    const file = await createMediaFile(tx, {
      objectId: upload.objectId,
      filename,
      container,
      quality,
      // An upgrade keeps the title's place in Recently added.
      addedAt: current?.addedAt,
      conversionRuleVersion: ruleVersion,
      ...(locked.kind === 'redownload'
        ? { backfillState: 'done', backfillReason: current?.backfillReason }
        : {}),
      // Copies are variants beside the HLS video, so a file without one gets none.
      ...(copies.planned.length > 0 && audio.hlsVideoObjectId
        ? {
            pendingCopyKinds: copies.planned,
            pendingCopiesUntil: new Date(Date.now() + PENDING_COPIES_MS),
          }
        : {}),
    })
    if (audio.hlsVideoObjectId) {
      await createVideoVariant(tx, file.id, audio.hlsVideoObjectId)
    }
    // In the same transaction as the swap, so players move only once every copy is in.
    for (const copy of copies.made) {
      await createVideoVariant(tx, file.id, copy.objectId)
    }
    const failedCopyKinds = copies.skipped
      .filter((copy) => copy.failed)
      .map((copy) => copy.kind)
    if (failedCopyKinds.length > 0) {
      await setMediaFileCopyKinds(tx, file.id, {
        pendingCopyKinds: file.pendingCopyKinds,
        failedCopyKinds,
      })
    }
    for (const copy of copies.skipped) {
      log().warn(
        {
          jobId: lease.jobId,
          mediaFileId: file.id,
          kind: copy.kind,
          failed: copy.failed,
          error: downloaderError(copy.error, 'no error given'),
        },
        'skipped a quality copy',
      )
    }
    await createAudioTracks(tx, file.id, audio.tracks)
    if (current) {
      // Moved before the link deletes the old file, so the title keeps its plays for eviction.
      await movePlaybackEvents(tx, current.id, file.id)
      if (locked.kind === 'redownload') {
        // Only a re-download passed the runtime check, so hand-added subtitles stay in sync.
        // Their objects then stay out of the release below.
        await moveManualSubtitleTracks(tx, current.id, file.id)
      }
    }
    const linked = await linkMediaFileToTarget(tx, {
      mediaFileId: file.id,
      target,
      replaceExisting: current !== null,
    })
    if (
      linked.status !== 'linked' ||
      linked.replacedFileId !== (current?.id ?? null)
    ) {
      // The title's file changed after the check above; roll back and let it retry.
      throw new ConnectError(
        'the title changed while finishing, try again',
        Code.Aborted,
      )
    }
    // Every object of the old copy, subtitles and audio included, goes with it.
    await createPendingReleases(
      tx,
      linked.replacedObjectIds,
      new Date(Date.now() + REPLACED_COPY_RELEASE_DELAY_MS),
    )
    await updateLeasedDownloadJob(tx, lease, {
      status: 'ready',
      mediaFileId: file.id,
      error: null,
    })
    await finished(file.id)
    await recordFinishedRelease(tx, locked, quality, container)
    return { kind: 'stored' as const, mediaFileId: file.id, duplicate: false }
  })
}

/**
 * Marks the leased Play now job as served by the relay and adds its title to the library with
 * no file, so the viewer's progress has a library title to go to. Finishing the job later only
 * adds the file. A repeat call keeps the original start time.
 */
async function startServing(
  ctx: ModuleContext,
  lease: DownloadJobLease,
): Promise<void> {
  const job = await getLeasedJob(ctx, lease)
  if (!isRelayMode(job.mode)) {
    throw notRelayJobError()
  }
  const fetched = await fetchCatalogTarget(
    resolveTmdb(ctx),
    downloadJobTarget(job),
  )
  await ctx.db.transaction(async (tx) => {
    const locked = await getLeasedDownloadJobForUpdate(tx, lease)
    if (!locked) {
      throw staleLeaseError()
    }
    await upsertCatalogTarget(tx, fetched)
    await updateLeasedDownloadJob(tx, lease, {
      servingStartedAt: locked.servingStartedAt ?? new Date(),
      leaseExpiresAt: leaseExpiry(),
    })
    if (locked.servingStartedAt === null) {
      await createDownloadJobEvents(tx, [
        {
          jobId: locked.id,
          kind: 'serving_started',
          details: {},
        },
      ])
    }
  })
}

/**
 * True once a job has waited 24 hours for room. A re-download never gives up, since eviction
 * makes room for it and a file whose re-download ended is never queued again.
 */
function storageWaitIsOver(
  job: DownloadJobRow,
  waitingSince: Date,
  now: Date,
): boolean {
  return (
    job.kind !== 'redownload' &&
    now.getTime() - waitingSince.getTime() >= STORAGE_WAIT_LIMIT_MS
  )
}

/**
 * Deals with a queued job whose expected size does not fit. A Play now job ends at once, since
 * its viewer is waiting to watch. Any other job stays queued and is checked again after the
 * retry wait, keeping its place, until it has waited 24 hours and ends unavailable. A
 * re-download keeps waiting.
 */
async function waitOrEndForStorage(
  tx: DbOrTx,
  job: DownloadJobRow,
  refusal: string,
  now: Date,
): Promise<void> {
  const waitingSince = job.waitingSince ?? now
  const gaveUp =
    job.mode === 'asap'
      ? `storage is low: ${refusal}`
      : storageWaitIsOver(job, waitingSince, now)
        ? `storage stayed full for 24 hours: ${refusal}`
        : null
  if (gaveUp) {
    await endQueuedDownloadJobForStorage(tx, job.id, {
      error: gaveUp,
      waitingSince,
    })
    await createDownloadJobEvents(tx, [
      { jobId: job.id, kind: 'unavailable', details: { error: gaveUp } },
    ])
    return
  }
  const retryAt = new Date(now.getTime() + STORAGE_WAIT_RETRY_MS)
  await holdQueuedDownloadJobForStorage(tx, job.id, {
    waitingSince,
    notBefore: retryAt,
  })
  await createDownloadJobEvents(tx, [
    {
      jobId: job.id,
      kind: 'storage_wait',
      details: { error: refusal, retryAt: timestampFromDate(retryAt) },
    },
  ])
}

export const module: ApiModule = {
  name: 'cinema-sources-downloader',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.claimDownloadJob,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        // Asking for work counts as contact for the NAS monitor's downloader check.
        downloaderContact.record()
        await recordDownloaderStatus(ctx, req.downloader)
        const now = new Date()
        // Read before taking the lock, so a slow Gateway never holds up uploads.
        const disk = await readCachedDisk(ctx.gateway)
        // A job whose expected size does not fit waits or ends, and a claimed job with no
        // candidate left cannot run, so it ends unavailable; either way the next one is tried.
        // Each pass takes a job off the claimable queue, so this always ends.
        for (;;) {
          const claimed = await ctx.db.transaction(async (tx) => {
            await lockTorrentChoice(tx)
            const next = await lockNextQueuedDownloadJob(tx, {
              now,
              relayOnly: req.asapOnly,
              busyTorrents: await getBusyTorrents(tx),
            })
            if (!next) {
              return null
            }
            // Checked before the claim, so the job's own estimate is not yet in flight. Once
            // claimed, the estimate counts as in flight and holds its room.
            const refusal = await getDownloadRefusal(
              ctx,
              tx,
              getDownloadJobEstimateBytes(next),
              disk,
            )
            if (refusal) {
              await waitOrEndForStorage(tx, next, refusal, now)
              return { task: undefined }
            }
            const row = (await claimQueuedDownloadJob(
              tx,
              next.id,
              leaseExpiry(),
            ))!
            const jobId = row.id
            const events: NewDownloadJobEvent[] = [
              { jobId, kind: 'claimed', details: {} },
            ]
            const claim = claimedTask(row)
            if (claim) {
              for (const candidateIndex of claim.candidateIndexes) {
                events.push({
                  jobId,
                  kind: 'attempt_started',
                  details: { candidateIndex },
                })
              }
            } else {
              const error = 'no candidates left to try'
              await updateLeasedDownloadJob(
                tx,
                { jobId, leaseToken: row.leaseToken! },
                { status: 'unavailable', error },
              )
              events.push({ jobId, kind: 'unavailable', details: { error } })
            }
            await createDownloadJobEvents(tx, events)
            return { task: claim?.task }
          })
          if (!claimed) {
            return {}
          }
          if (claimed.task) {
            return { task: claimed.task }
          }
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.reportRaceWinner,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        const candidateIndex = parseInput(
          candidateIndexSchema,
          req.candidateIndex,
        )
        const row = await recordRaceWinner(
          ctx.db,
          lease,
          { candidateIndex, racers: req.racers },
          leaseExpiry(),
        )
        return { leaseExpiresAt: timestampFromDate(row.leaseExpiresAt!) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.reportDownloadProgress,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        // A downloader busy with long jobs stops asking for work, so progress counts too.
        downloaderContact.record()
        await recordDownloaderStatus(ctx, req.downloader)
        const lease = leaseFrom(req)
        const live = liveReportFrom(req)
        const downloadedBytes = parseInput(
          nonNegativeBigintSchema,
          req.downloadedBytes,
          'downloaded_bytes is out of range',
        )
        const totalBytes =
          req.totalBytes === undefined
            ? undefined
            : parseInput(
                nonNegativeBigintSchema,
                req.totalBytes,
                'total_bytes is out of range',
              )
        const step = downloadStepFromWire(req.step)
        const copy = live?.copy ?? null
        const row = await ctx.db.transaction(async (tx) => {
          const job = await getLeasedDownloadJobForUpdate(tx, lease)
          if (!job) {
            return null
          }
          // A copy started once its kind differs from the last one logged, also when its encode
          // goes on after a wait.
          const lastCopy =
            copy &&
            job.downloaderStep &&
            COPY_STEPS.includes(job.downloaderStep)
              ? await getLatestCopyStartedKind(tx, job.id)
              : null
          const copyStarted =
            copy && copyKindToWire(copy.kind) !== lastCopy ? copy.kind : null
          await createDownloadJobEvents(
            tx,
            progressEvents(job, {
              step,
              copyStarted,
              stalled: req.stalled,
              fileChoice: req.fileChoice,
            }),
          )
          return updateLeasedDownloadJob(tx, lease, {
            downloadedBytes,
            ...(totalBytes === undefined ? {} : { totalBytes }),
            ...(step === null ? {} : { downloaderStep: step }),
            // An upgrade can wait days for its copies, long enough for a few outages. The
            // downloader itself gives up copies that keep crashing it.
            ...(step && COPY_STEPS.includes(step)
              ? { leaseExpirations: 0 }
              : {}),
            stalledAt: req.stalled ? new Date() : null,
            leaseExpiresAt: leaseExpiry(),
          })
        })
        if (!row) {
          return { cancelled: true }
        }
        if (live) {
          liveDownloadStats.recordJob(
            row.id,
            {
              leaseToken: lease.leaseToken,
              leaseExpiresAt: row.leaseExpiresAt!,
            },
            live,
          )
        } else {
          // The fetch, a conversion step, a copy or saving just ended, so the Portal stops showing
          // it now rather than when the entry expires.
          liveDownloadStats.clearJob(row.id, lease.leaseToken)
        }
        return {
          leaseExpiresAt: timestampFromDate(row.leaseExpiresAt!),
          cancelled: false,
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.startServingDownload,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        await startServing(ctx, lease)
        return {}
      },
    )

    router.rpc(
      CinemaSourcesService.method.prepareDownloadUpload,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        const sizeBytes = parseInput(positiveSizeSchema, req.sizeBytes)
        const manifestHash = parseInput(manifestHashSchema, req.manifestHash)
        const copyKind = req.copyKind ? copyKindFromWire(req.copyKind) : null
        const row = await updateLeasedDownloadJob(ctx.db, lease, {
          leaseExpiresAt: leaseExpiry(),
        })
        let estimateBytes: bigint
        if (row) {
          // A copy sent with the finish has no estimate, so it must fit whole.
          estimateBytes = copyKind ? 0n : getDownloadJobEstimateBytes(row)
        } else if (copyKind) {
          estimateBytes = await pendingCopyEstimateBytes(ctx, lease, copyKind)
        } else {
          throw staleLeaseError()
        }
        await checkDownloadUploadFits(ctx, { sizeBytes, estimateBytes })
        // The upload then holds its room until finish claims it, so later tickets see it.
        if (
          row &&
          copyKind &&
          !(await addLeasedDownloadJobCopyTicketBytes(ctx.db, lease, sizeBytes))
        ) {
          throw staleLeaseError()
        }
        const { ticket } = signUploadTicket(ctx.config.ticketSecret, {
          namespace: APP_NAMESPACE.cinema,
          maxSizeBytes: sizeBytes,
          manifestHash,
        })
        return { uploadTicket: ticket }
      },
    )

    router.rpc(
      CinemaSourcesService.method.finishDownloadJob,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        const objectId = req.objectId.trim()
          ? parseInput(objectIdSchema, req.objectId)
          : null
        // Every upload the request names, so a refused finish can remove them all.
        const uploaded = [
          req.objectId,
          req.hlsVideoObjectId,
          ...req.audioTracks.flatMap((track) => [
            track.objectId,
            track.aacFallbackObjectId,
          ]),
          ...req.copies.map((copy) => copy.objectId),
        ]
          .map((id) => id.trim())
          .filter((id) => objectIdSchema.safeParse(id).success)

        try {
          // A retry after a lost reply gets the same answer. A duplicate keeps no file link on
          // the job, so its answer comes from the finished event.
          const done = await getDownloadJobById(ctx.db, lease.jobId)
          if (
            done?.status === 'ready' &&
            done.leaseToken === lease.leaseToken
          ) {
            const mediaFileId =
              done.mediaFileId ??
              (await getFinishedMediaFileId(ctx.db, done.id))
            if (mediaFileId) {
              return { mediaFileId, duplicate: done.mediaFileId === null }
            }
          }

          const quality = storedQualityFromWire(req.quality)
          const audio = downloadedAudioFromWire(req)
          const upload = finishedUploadFromWire(objectId, req.filename, audio)
          // Zero means the downloader did not say, so the file counts as old.
          const ruleVersion = req.conversionRuleVersion || null
          const copies = finishCopiesFromWire(req)
          if (copies.made.length > 0 && !audio.hlsVideoObjectId) {
            // Copies are variants beside the HLS video, so one would play as the original.
            throw new ConnectError(
              'quality copies need the HLS video',
              Code.InvalidArgument,
            )
          }
          const copyIds = copies.made.map((copy) => copy.objectId)
          const otherIds = new Set([objectId, ...hlsCopyObjectIds(audio)])
          if (
            new Set(copyIds).size !== copyIds.length ||
            copyIds.some((id) => otherIds.has(id))
          ) {
            throw new ConnectError(
              'each quality copy needs its own object',
              Code.InvalidArgument,
            )
          }
          const outcome = await finishJob(
            ctx,
            lease,
            upload,
            quality,
            audio,
            ruleVersion,
            copies,
          )
          if (outcome.kind === 'redownload_ended') {
            // The job has ended, so the catch below removes the uploads.
            throw redownloadEndedError(outcome.reason)
          }
          if (outcome.duplicate) {
            await deleteUnclaimedObjects(ctx, uploaded)
          }
          return {
            mediaFileId: outcome.mediaFileId,
            duplicate: outcome.duplicate,
          }
        } catch (raw) {
          const err = isPostgresNotReady(raw) ? serviceUnavailableError() : raw
          // The downloader retries passing errors with the same uploads and drops the job on any
          // other, so only then remove them. The orphan sweeper catches a retry that gives up.
          if (!FINISH_RETRY_CODES.has(ConnectError.from(err).code)) {
            await deleteUnclaimedObjects(ctx, uploaded).catch(() => {})
          }
          throw err
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.failDownloadJob,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        const error = downloaderError(req.error, 'download failed')
        const kind =
          req.kind === DownloadFailureKind.UNSPECIFIED
            ? DownloadFailureKind.RELEASE
            : req.kind

        const next = await ctx.db.transaction(async (tx) => {
          const job = await getLeasedDownloadJobForUpdate(tx, lease)
          if (!job) {
            throw staleLeaseError()
          }
          // Not the release's fault and may pass later, so the same candidate goes back to the
          // queue with its attempts and release history untouched.
          if (kind === DownloadFailureKind.RETRYABLE) {
            if (!(await releaseLeasedDownloadJob(tx, lease))) {
              throw staleLeaseError()
            }
            await createDownloadJobEvents(tx, [
              {
                jobId: job.id,
                kind: 'attempt_failed',
                details: {
                  candidateIndex: job.attempts,
                  step: req.step,
                  error,
                  kind,
                },
              },
            ])
            return null
          }
          // Until a race has a winner, no single release can be blamed.
          if (
            kind === DownloadFailureKind.WRONG_AUDIO &&
            !(isRelayMode(job.mode) && job.raceWinner === null)
          ) {
            const { main } = wantedAudio(
              job.audioLanguage,
              job.originalLanguage,
            )
            await recordMissingAudio(tx, job, main ? [main] : [], {
              dropFromSiblings: job.redownloadReason === 'missing_audio',
            })
          }
          const outcome = await failDownloadAttempt(tx, job, {
            details: { step: req.step, error, kind },
            recordRelease:
              kind !== DownloadFailureKind.SKIPPED &&
              kind !== DownloadFailureKind.WRONG_AUDIO,
            advance: { leaseExpiresAt: leaseExpiry() },
          })
          return outcome.kind === 'next'
            ? downloadTaskToWire(outcome.row, outcome.candidate)
            : null
        })
        return next ? { next } : {}
      },
    )

    router.rpc(
      CinemaSourcesService.method.waitForStorage,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        const error = downloaderError(req.error, 'storage is full')
        const copyKind = req.copyKind ? copyKindFromWire(req.copyKind) : null
        const now = new Date()
        return ctx.db.transaction(async (tx) => {
          const job = await getLeasedDownloadJobForUpdate(tx, lease)
          if (!job) {
            throw staleLeaseError()
          }
          const waitingSince = job.waitingSince ?? now
          if (copyKind && storageWaitIsOver(job, waitingSince, now)) {
            // Only the copy gives up and the job goes on. The wait stays on record, so a later
            // copy that does not fit gives up at once, but no longer holds back upgrades.
            await updateLeasedDownloadJob(tx, lease, {
              notBefore: null,
              leaseExpiresAt: leaseExpiry(),
            })
            await createDownloadJobEvents(tx, [
              {
                jobId: job.id,
                kind: 'storage_wait',
                details: {
                  error: downloaderError(
                    `gave up the ${copyKind} copy after 24 hours: ${error}`,
                    error,
                  ),
                },
              },
            ])
            return { gaveUp: true }
          }
          if (storageWaitIsOver(job, waitingSince, now)) {
            // Not the copy's fault, so its attempts and release history stay as they are.
            const gaveUp = downloaderError(
              `storage stayed full for 24 hours: ${error}`,
              error,
            )
            await updateLeasedDownloadJob(tx, lease, {
              status: 'unavailable',
              error: gaveUp,
              notBefore: null,
            })
            await createDownloadJobEvents(tx, [
              {
                jobId: job.id,
                kind: 'unavailable',
                details: { error: gaveUp },
              },
            ])
            return { gaveUp: true }
          }
          const retryAt = new Date(now.getTime() + STORAGE_WAIT_RETRY_MS)
          await updateLeasedDownloadJob(tx, lease, {
            waitReason: 'low_storage',
            waitingSince,
            notBefore: retryAt,
            leaseExpiresAt: leaseExpiry(),
          })
          await createDownloadJobEvents(tx, [
            {
              jobId: job.id,
              kind: 'storage_wait',
              details: { error, retryAt: timestampFromDate(retryAt) },
            },
          ])
          return { retryAt: timestampFromDate(retryAt) }
        })
      },
    )

    router.rpc(CinemaSourcesService.method.planCopies, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const lease = leaseFrom(req)
      const video = probedVideoFromWire(req.video)
      await getLeasedJob(ctx, lease)
      return { copies: planCopies(video).map(plannedCopyToWire) }
    })

    router.rpc(CinemaSourcesService.method.addCopy, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const lease = leaseFrom(req)
      const objectId = parseInput(objectIdSchema, req.objectId)
      try {
        const kind = copyKindFromWire(req.kind)
        const mediaFileId = await getFinishedJobFileId(ctx, lease)
        if (!mediaFileId) {
          throw copyFileGoneError()
        }
        // A retry after a lost reply finds its variant, however late it comes.
        const before = await getVideoVariantByObjectId(ctx.db, objectId)
        if (before?.mediaFileId === mediaFileId) {
          return {}
        }
        const stored = await inspectHlsCopy(ctx, objectId)
        await ctx.db.transaction(async (tx) => {
          // Locked, so the file cannot be removed or replaced before the variant is in, and a
          // retry racing the first call waits here and then finds its variant.
          const file = await lockMediaFileById(tx, mediaFileId)
          if (!file) {
            throw copyFileGoneError()
          }
          const added = await getVideoVariantByObjectId(tx, objectId)
          if (added?.mediaFileId === file.id) {
            return
          }
          // Only a planned copy not yet added or skipped, so a file never holds two of a kind.
          if (!file.pendingCopyKinds.includes(kind)) {
            throw copyNotPendingError()
          }
          await claimServerObject(tx, {
            app: 'cinema',
            objectId,
            bytes: stored.sizeBytes,
          })
          await createVideoVariant(tx, file.id, objectId)
          await setMediaFileCopyKinds(tx, file.id, {
            pendingCopyKinds: file.pendingCopyKinds.filter((k) => k !== kind),
            failedCopyKinds: file.failedCopyKinds,
          })
        })
        return {}
      } catch (raw) {
        const err = isPostgresNotReady(raw) ? serviceUnavailableError() : raw
        // As with finish, only an error the downloader retries keeps the upload.
        if (!FINISH_RETRY_CODES.has(ConnectError.from(err).code)) {
          await deleteUnclaimedObject(ctx, objectId).catch(() => {})
        }
        throw err
      }
    })

    router.rpc(CinemaSourcesService.method.skipCopy, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const lease = leaseFrom(req)
      const kind = copyKindFromWire(req.kind)
      const failed = copySkipFailedFromWire(req.reason)
      const error = downloaderError(req.error, 'no error given')
      const mediaFileId = await getFinishedJobFileId(ctx, lease)
      if (!mediaFileId) {
        return {}
      }
      await ctx.db.transaction(async (tx) => {
        const file = await lockMediaFileById(tx, mediaFileId)
        if (!file) {
          return
        }
        await setMediaFileCopyKinds(tx, file.id, {
          pendingCopyKinds: file.pendingCopyKinds.filter((k) => k !== kind),
          failedCopyKinds:
            failed && !file.failedCopyKinds.includes(kind)
              ? [...file.failedCopyKinds, kind]
              : file.failedCopyKinds,
        })
        log().warn(
          { jobId: lease.jobId, mediaFileId: file.id, kind, failed, error },
          'skipped a quality copy',
        )
      })
      return {}
    })

    router.rpc(
      CinemaSourcesService.method.releaseDownloadJob,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const lease = leaseFrom(req)
        await ctx.db.transaction(async (tx) => {
          const row = await releaseLeasedDownloadJob(tx, lease)
          if (row) {
            await createDownloadJobEvents(tx, [
              { jobId: row.id, kind: 'released', details: {} },
            ])
          }
        })
        return {}
      },
    )
  },
}
