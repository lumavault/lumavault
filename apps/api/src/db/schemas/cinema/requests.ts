import type { AddonPackScope, AddonReleaseType } from '#/lib/addons/types.js'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { user } from '../auth.js'
import { cinemaMediaFiles, cinemaQualityPreset } from '../cinema.js'
import { cinemaSchema } from '../namespaces.js'

// Tables in the cinema Postgres schema for viewer requests and the download jobs that fetch
// requested titles. Titles are keyed by TMDB IDs because they are not in the library yet.

// Enums

// Declared high first, so ordering by priority hands out high-priority jobs first.
export const cinemaRequestPriority = cinemaSchema.enum('request_priority', [
  'high',
  'medium',
  'low',
])

// when_ready is Download and asap is Play now. Play now is claimed ahead of Download.
export const cinemaRequestMode = cinemaSchema.enum('request_mode', [
  'when_ready',
  'asap',
])

// What a job does when no release has its audio language.
export const cinemaMissingAudio = cinemaSchema.enum('missing_audio', [
  'fall_back_to_english',
  'stop',
])

// Queued and downloading jobs are active; the rest are kept as history.
export const cinemaDownloadJobStatus = cinemaSchema.enum(
  'download_job_status',
  ['queued', 'downloading', 'ready', 'unavailable', 'cancelled'],
)

// Why a job exists: a viewer asked for it, the upgrade sweep wants a better copy, or a sweep
// fetches a stored title again. Declared in claim order, so ordering by kind hands out
// requests first and re-downloads last.
export const cinemaDownloadJobKind = cinemaSchema.enum('download_job_kind', [
  'request',
  'upgrade',
  'redownload',
])

// Why a re-download was queued: the stored copy was made by an older conversion rule, or it
// lacks an audio language its title wants, or it lacks quality copies.
export const cinemaRedownloadReason = cinemaSchema.enum('redownload_reason', [
  'conversion_rule',
  'missing_audio',
  'missing_copies',
])

// What the downloader last reported doing with a job. Steps the API works out from other
// columns, such as finding a copy or waiting in line, are not stored.
export const cinemaDownloadStep = cinemaSchema.enum('download_step', [
  'connecting',
  'downloading',
  'preparing_playback',
  'converting',
  'saving',
  'waiting_for_disk',
  'copying',
  'waiting_for_conversion',
  'converting_audio',
  'extracting_subtitles',
  'waiting_for_copies',
])

// Why a job is waiting instead of being worked on. Low storage means its file was refused for
// space, or will not fit yet.
export const cinemaDownloadWaitReason = cinemaSchema.enum(
  'download_wait_reason',
  ['low_storage'],
)

// What a download job event records. Requested and joined name the viewer, cancelled names
// who cancelled, and first frame and buffering come from a viewer's player.
export const cinemaDownloadJobEventKind = cinemaSchema.enum(
  'download_job_event_kind',
  [
    'ranked',
    'requeued',
    'requested',
    'joined',
    'claimed',
    'attempt_started',
    'step_changed',
    'race_finished',
    'file_chosen',
    'attempt_failed',
    'released',
    'serving_started',
    'stall_started',
    'stall_ended',
    'finished',
    'unavailable',
    'cancelled',
    'first_frame',
    'buffering',
    'storage_wait',
    'copy_started',
  ],
)

// One ranked candidate chosen for a job. Exactly one of httpsUrl or infoHash is set.
export interface StoredCandidate {
  sourceId: string
  sourceName: string
  streamTitle: string
  transport: 'https' | 'bittorrent'
  httpsUrl?: string
  infoHash?: string
  fileIndex?: number
  trackers?: string[]
  resolutionHeight?: number
  sizeBytes?: number
  seeders?: number
  packScope?: AddonPackScope
  releaseType?: AddonReleaseType
  releaseGroup?: string
  bingeGroup?: string
}

// Download jobs

// One row per attempt to fetch a movie or episode. The partial unique indexes allow only one
// active job per title, while finished, failed, and cancelled jobs stay as history.
export const cinemaDownloadJobs = cinemaSchema.table(
  'download_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbMovieId: integer('tmdb_movie_id'),
    tmdbSeriesId: integer('tmdb_series_id'),
    seasonNumber: integer('season_number'),
    episodeNumber: integer('episode_number'),
    // Saved at request time so job lists need no catalog lookup.
    displayTitle: text('display_title').notNull(),
    // Episode name for an episode job, saved at request time. Null for a movie or when unknown.
    episodeTitle: text('episode_title'),
    // Relative TMDB poster path for a movie or series, saved at request time.
    posterPath: text('poster_path'),
    // Relative TMDB still path for an episode, saved at request time. Null for a movie or when unknown.
    stillPath: text('still_path'),
    kind: cinemaDownloadJobKind('kind').notNull().default('request'),
    // Null for other kinds, and for re-downloads queued before reasons were stored.
    redownloadReason: cinemaRedownloadReason('redownload_reason'),
    // Highest priority among the job's requests.
    priority: cinemaRequestPriority('priority').notNull(),
    status: cinemaDownloadJobStatus('status').notNull().default('queued'),
    // Ranked list, null until candidates are chosen.
    candidates: jsonb('candidates').$type<StoredCandidate[]>(),
    // The quality preset the candidates were ranked for, saved so history stays true when the
    // settings change. Null until ranked and for jobs ranked before it was saved.
    targetPreset: cinemaQualityPreset('target_preset'),
    // The title's original language (ISO 639-1) as ranking saw it, null when TMDB did not say.
    // The downloader plays the matching audio track first.
    originalLanguage: text('original_language'),
    // The audio language (ISO 639-1) the job downloads in, null to use the original language.
    // Viewers who join later share it. It changes when the job falls back to the original
    // language or English, and when the title's main audio changes while the job is queued.
    audioLanguage: text('audio_language'),
    // The title's main audio language when the job was queued, null for the original language.
    // Unlike audio language it stays when the job falls back.
    requestedAudioLanguage: text('requested_audio_language'),
    whenAudioMissing: cinemaMissingAudio('when_audio_missing')
      .notNull()
      .default('fall_back_to_english'),
    // Whether the downloader drops releases without the audio language. Turned off when the job
    // falls back to the last language it can try.
    audioCheck: boolean('audio_check').notNull().default(true),
    // Failed candidates so far; the next one to try is at this index.
    attempts: integer('attempts').notNull().default(0),
    // Lease expirations on the current candidate, so one that keeps crashing the downloader is
    // failed rather than retried forever. Resets when the job moves to another candidate.
    leaseExpirations: integer('lease_expirations').notNull().default(0),
    // Ranking passes in a row that got no answer while the job had no candidates, and when the
    // candidate sweep may ask sources again. Both reset once candidates are stored.
    rankFailures: integer('rank_failures').notNull().default(0),
    nextRankAt: timestamp('next_rank_at', { withTimezone: true }),
    // When sources may first be asked for the episode, worked out from its TMDB air date. Null
    // for a movie or an episode with no air date. A job queued before it waits until then.
    releaseAt: timestamp('release_at', { withTimezone: true }),
    // When a source first offered any copy of the title for this job, null until one does. A
    // fresh episode holds out for 1080p for a while from then.
    firstOfferedAt: timestamp('first_offered_at', { withTimezone: true }),
    // When the candidate sweep last asked sources for the job, null until it first does.
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    // When someone last pressed Check now on the job, so presses can be spaced out.
    checkNowPressedAt: timestamp('check_now_pressed_at', {
      withTimezone: true,
    }),
    downloadedBytes: bigint('downloaded_bytes', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    totalBytes: bigint('total_bytes', { mode: 'bigint' }),
    // Sizes of the copy tickets granted under the current lease for copies sent with the
    // finish, so their uploads hold room until finish claims them. Reset on every claim.
    copyTicketBytes: bigint('copy_ticket_bytes', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    error: text('error'),
    // Null when no downloader holds the job.
    downloaderStep: cinemaDownloadStep('downloader_step'),
    // Fastest mode among the job's requests; a Play now request makes the job Play now.
    mode: cinemaRequestMode('mode').notNull().default('when_ready'),
    // Index of the candidate that won the Play now race, null until reported.
    raceWinner: integer('race_winner'),
    // Set once the relay can serve the job.
    servingStartedAt: timestamp('serving_started_at', { withTimezone: true }),
    // When the relay last reported a stall, cleared by a progress report without one.
    stalledAt: timestamp('stalled_at', { withTimezone: true }),
    // Set together while the job waits; waiting since starts the clock that ends it unavailable.
    waitReason: cinemaDownloadWaitReason('wait_reason'),
    waitingSince: timestamp('waiting_since', { withTimezone: true }),
    // The job is not worked on again before this time.
    notBefore: timestamp('not_before', { withTimezone: true }),
    // Replaced on every claim, so a downloader that lost its lease cannot act on the job.
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    mediaFileId: uuid('media_file_id').references(() => cinemaMediaFiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'download_jobs_exactly_one_target',
      sql`(${t.tmdbMovieId} is not null and ${t.tmdbSeriesId} is null and ${t.seasonNumber} is null and ${t.episodeNumber} is null)
        or (${t.tmdbMovieId} is null and ${t.tmdbSeriesId} is not null and ${t.seasonNumber} is not null and ${t.episodeNumber} is not null)`,
    ),
    check(
      'download_jobs_tmdb_movie_id_positive',
      sql`${t.tmdbMovieId} is null or ${t.tmdbMovieId} > 0`,
    ),
    check(
      'download_jobs_tmdb_series_id_positive',
      sql`${t.tmdbSeriesId} is null or ${t.tmdbSeriesId} > 0`,
    ),
    check(
      'download_jobs_season_number_nonnegative',
      sql`${t.seasonNumber} is null or ${t.seasonNumber} >= 0`,
    ),
    check(
      'download_jobs_episode_number_positive',
      sql`${t.episodeNumber} is null or ${t.episodeNumber} >= 1`,
    ),
    check('download_jobs_attempts_range', sql`${t.attempts} between 0 and 3`),
    check(
      'download_jobs_lease_expirations_nonnegative',
      sql`${t.leaseExpirations} >= 0`,
    ),
    check(
      'download_jobs_rank_failures_nonnegative',
      sql`${t.rankFailures} >= 0`,
    ),
    check(
      'download_jobs_race_winner_range',
      sql`${t.raceWinner} is null or ${t.raceWinner} between 0 and 2`,
    ),
    check(
      'download_jobs_wait_set_together',
      sql`(${t.waitReason} is null) = (${t.waitingSince} is null)`,
    ),
    check(
      'download_jobs_downloaded_bytes_nonnegative',
      sql`${t.downloadedBytes} >= 0`,
    ),
    check(
      'download_jobs_total_bytes_nonnegative',
      sql`${t.totalBytes} is null or ${t.totalBytes} >= 0`,
    ),
    uniqueIndex('download_jobs_one_active_per_movie')
      .on(t.tmdbMovieId)
      .where(
        sql`${t.tmdbMovieId} is not null and ${t.status} in ('queued', 'downloading')`,
      ),
    uniqueIndex('download_jobs_one_active_per_episode')
      .on(t.tmdbSeriesId, t.seasonNumber, t.episodeNumber)
      .where(
        sql`${t.tmdbSeriesId} is not null and ${t.status} in ('queued', 'downloading')`,
      ),
    // Kind first, then Play now (false sorts before true), then priority,
    // then age. Every key is written as SQL because drizzle-kit reads all keys of an expression
    // index as expressions, and plain columns here would show as a change on every push.
    index('download_jobs_claim_idx')
      .on(
        sql`${t.kind}`,
        sql`(${t.mode} = 'when_ready')`,
        sql`${t.priority}`,
        sql`${t.createdAt}`,
      )
      .where(sql`${t.status} = 'queued'`),
    index('download_jobs_created_at_idx').on(t.createdAt, t.id),
  ],
)

// Requests

// One row per viewer per job. A season request adds one row per episode. A request's status
// is its job's status, so finishing a job never touches requests.
export const cinemaRequests = cinemaSchema.table(
  'requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => cinemaDownloadJobs.id, { onDelete: 'cascade' }),
    priority: cinemaRequestPriority('priority').notNull(),
    mode: cinemaRequestMode('mode').notNull().default('when_ready'),
    // Queued for the viewer as the episodes after one they played or asked for, not asked for
    // themselves. Asking for the title clears it.
    autoQueued: boolean('auto_queued').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('requests_user_job_unique').on(t.userId, t.jobId),
    index('requests_job_id_idx').on(t.jobId),
  ],
)

// Download job events

// Append-only log of what happened to a job, kept as long as the job. Each row is written in
// the same transaction as the change it records. The identity ID keeps events from one
// transaction in order, since they share a timestamp.
export const cinemaDownloadJobEvents = cinemaSchema.table(
  'download_job_events',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => cinemaDownloadJobs.id, { onDelete: 'cascade' }),
    kind: cinemaDownloadJobEventKind('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // The kind's event message from sources.proto in its JSON form.
    details: jsonb('details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    // The viewer or Super-Admin the event is about, when there is one.
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('download_job_events_job_id_occurred_at_idx').on(
      t.jobId,
      t.occurredAt,
      t.id,
    ),
  ],
)
