import type {
  cinemaDownloadJobKind,
  cinemaDownloadJobs,
  cinemaDownloadJobStatus,
  cinemaDownloadStep,
  cinemaMissingAudio,
  cinemaRedownloadReason,
  cinemaRequestMode,
  cinemaRequestPriority,
  StoredCandidate,
} from '#/db/schemas/cinema/requests.js'

/** A download job row in cinema.download_jobs. */
export type DownloadJobRow = typeof cinemaDownloadJobs.$inferSelect

/** high, medium, or low; Postgres orders them high first. */
export type RequestPriorityValue =
  (typeof cinemaRequestPriority.enumValues)[number]

/** when_ready (Download) or asap (Play now). */
export type RequestModeValue = (typeof cinemaRequestMode.enumValues)[number]

/** What a job does when no release has its audio language. */
export type MissingAudioValue = (typeof cinemaMissingAudio.enumValues)[number]

/** request, upgrade, or redownload, in claim order. */
export type DownloadJobKindValue =
  (typeof cinemaDownloadJobKind.enumValues)[number]

/** conversion_rule, missing_audio, or missing_copies. */
export type RedownloadReasonValue =
  (typeof cinemaRedownloadReason.enumValues)[number]

export type DownloadJobStatusValue =
  (typeof cinemaDownloadJobStatus.enumValues)[number]

/** A step the downloader reports; steps the API works out on read are not stored. */
export type DownloadStepValue = (typeof cinemaDownloadStep.enumValues)[number]

/** The movie or episode a job fetches, by TMDB IDs. */
export type DownloadTarget =
  | { kind: 'movie'; tmdbMovieId: number }
  | {
      kind: 'episode'
      tmdbSeriesId: number
      seasonNumber: number
      episodeNumber: number
    }

/** What it takes to queue a job for a title. */
export interface NewDownloadJob {
  target: DownloadTarget
  displayTitle: string
  /** Episode name for an episode job, when known. */
  episodeTitle?: string | null
  /** Relative TMDB poster path for a movie or series, when known. */
  posterPath?: string | null
  /** Relative TMDB still path for an episode, when known. */
  stillPath?: string | null
  /** Omitted for a viewer's request. */
  kind?: DownloadJobKindValue
  /** Set for a re-download only. */
  redownloadReason?: RedownloadReasonValue
  priority: RequestPriorityValue
  mode: RequestModeValue
  /** ISO 639-1 audio language the viewer asked for; omitted for the title's original language. */
  audioLanguage?: string | null
  /** The title's original language, when the job comes with candidates already ranked. */
  originalLanguage?: string | null
  /** Omitted to fall back to English. */
  whenAudioMissing?: MissingAudioValue
  /** When sources may first be asked, from the episode's air date; omitted for a movie or no date. */
  releaseAt?: Date | null
  /**
   * Added to the job's created time, so jobs queued in one transaction, which would share it,
   * are claimed in the order of their delays within a priority; omitted for no delay.
   */
  queueDelayMs?: number
  /** Already ranked candidates, as an upgrade job has; omitted for the candidate worker to choose. */
  candidates?: StoredCandidate[]
  /** The quality preset the job was ranked for; omitted for the candidate worker to set. */
  targetPreset?: DownloadJobRow['targetPreset']
}

/** Identifies a job held by one downloader. */
export interface DownloadJobLease {
  jobId: string
  leaseToken: string
}

/** Fields a lease holder may change on its job. */
export type LeasedDownloadJobChanges = Partial<
  Pick<
    typeof cinemaDownloadJobs.$inferInsert,
    | 'status'
    | 'attempts'
    | 'leaseExpirations'
    | 'error'
    | 'downloadedBytes'
    | 'totalBytes'
    | 'copyTicketBytes'
    | 'leaseExpiresAt'
    | 'mediaFileId'
    | 'candidates'
    | 'targetPreset'
    | 'raceWinner'
    | 'audioLanguage'
    | 'audioCheck'
    | 'servingStartedAt'
    | 'stalledAt'
    | 'downloaderStep'
    | 'waitReason'
    | 'waitingSince'
    | 'notBefore'
    | 'rankFailures'
    | 'nextRankAt'
  >
>
