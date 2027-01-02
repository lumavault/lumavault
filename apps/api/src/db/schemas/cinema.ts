import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { user } from './auth.js'
import { iamObjectClaims } from './iam.js'
import { cinemaSchema } from './namespaces.js'

// Every table in the cinema Postgres schema: matched catalog titles (movies, series, and
// episodes), uploaded media files, subtitle tracks, and per-user watch progress.

// Enums

export const cinemaMediaFileKind = cinemaSchema.enum('media_file_kind', [
  'original',
])

// Fixed download qualities, declared highest first so ordering ascending puts the best first.
// play_now is the watchable floor: Play now downloads at it, and stored copies below 720p
// record it.
export const cinemaQualityPreset = cinemaSchema.enum('quality_preset', [
  '4k_remux',
  '4k',
  '1080p',
  '720p',
  'play_now',
])

export const cinemaVideoCodec = cinemaSchema.enum('video_codec', [
  'h264',
  'hevc',
  'av1',
])

// HLS VIDEO-RANGE of a stored video fMP4, read from its header.
export const cinemaVideoRange = cinemaSchema.enum('video_range', [
  'sdr',
  'pq',
  'hlg',
])

// Where a subtitle track came from: extracted by the downloader from the file it fetched, or
// added by hand. Hand-added tracks move to the new file when a re-download replaces the old one.
export const cinemaSubtitleSource = cinemaSchema.enum('subtitle_source', [
  'download',
  'manual',
])

// A quality copy a file can hold besides its original: an H.264 copy at one quality tier, or an
// HEVC 10-bit copy that keeps the range of a 4K HEVC original. An HEVC or AV1 original's own-size
// H.264 copy is the H.264 kind of its own tier. Stored as checked text, since drizzle-kit keeps
// re-altering enum arrays and array defaults.
export const COPY_KINDS = [
  'h264_1080p',
  'h264_720p',
  'h264_480p',
  'hevc_4k',
  'hevc_1080p',
  'hevc_720p',
] as const
export type CopyKind = (typeof COPY_KINDS)[number]

// Where a file stands in the re-download backfill: its re-download is queued, it ended with no
// replacement, or the file is itself a re-download. Null until the sweep first queues it.
export const cinemaBackfillState = cinemaSchema.enum('backfill_state', [
  'queued',
  'failed',
  'done',
])

// Which sweep last queued the file's re-download: it was made by an older conversion rule, or it
// lacked quality copies. A re-download takes over the reason of the file it replaces, so a title
// is downloaded again for its copies only once under each conversion rule, whatever came of it.
export const cinemaBackfillReason = cinemaSchema.enum('backfill_reason', [
  'old_rule',
  'missing_copies',
])

// One fragment of a stored fMP4: byte offset, byte length, duration in seconds, and the
// length from its start through its first sample, which the I-frame playlist names.
export type StoredFragment = [
  offset: number,
  length: number,
  durationSeconds: number,
  iframeLength: number,
]

// One official YouTube trailer or teaser of a movie or series. The trailers column keeps
// them in display order.
export type StoredTrailer = {
  youtubeKey: string
  name: string
}

// Catalog

// One row per TMDB movie ID. Art paths are internal TMDB relative paths for the art worker;
// clients receive signed Gateway URLs built from the stored art object IDs.
export const cinemaMovies = cinemaSchema.table(
  'movies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id').notNull().unique(),
    title: text('title').notNull(),
    overview: text('overview').notNull().default(''),
    releaseYear: integer('release_year'),
    runtimeMinutes: integer('runtime_minutes'),
    // ISO 639-1 code from TMDB, null until known.
    originalLanguage: text('original_language'),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    posterSyncedPath: text('poster_synced_path'),
    backdropSyncedPath: text('backdrop_synced_path'),
    // Failed copies in a row for each art slot, when the art worker may try again, and the
    // TMDB path it gave up on after repeated 404s. A new path is tried again.
    posterFailures: integer('poster_failures').notNull().default(0),
    posterNextTryAt: timestamp('poster_next_try_at', { withTimezone: true }),
    posterGaveUpPath: text('poster_gave_up_path'),
    backdropFailures: integer('backdrop_failures').notNull().default(0),
    backdropNextTryAt: timestamp('backdrop_next_try_at', {
      withTimezone: true,
    }),
    backdropGaveUpPath: text('backdrop_gave_up_path'),
    // A second copy of the backdrop at TMDB original size, for heroes and title pages. The
    // backdrop slot above holds a smaller copy that cards use and heroes show first.
    backdropFullSyncedPath: text('backdrop_full_synced_path'),
    backdropFullFailures: integer('backdrop_full_failures')
      .notNull()
      .default(0),
    backdropFullNextTryAt: timestamp('backdrop_full_next_try_at', {
      withTimezone: true,
    }),
    backdropFullGaveUpPath: text('backdrop_full_gave_up_path'),
    posterObjectId: text('poster_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    backdropObjectId: text('backdrop_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    backdropFullObjectId: text('backdrop_full_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    // TMDB details kept by the details worker. Age rating is the US certification, and the
    // score is the TMDB vote average, null when no one has voted.
    ageRating: text('age_rating'),
    tmdbScore: real('tmdb_score'),
    trailers: jsonb('trailers').$type<StoredTrailer[]>().notNull().default([]),
    // Failed details fetches in a row, and when the details worker fetches next. Null means
    // never fetched, which the worker handles first.
    detailsFailures: integer('details_failures').notNull().default(0),
    detailsNextFetchAt: timestamp('details_next_fetch_at', {
      withTimezone: true,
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
    check('movies_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check(
      'movies_release_year_positive',
      sql`${t.releaseYear} is null or ${t.releaseYear} > 0`,
    ),
    check(
      'movies_runtime_minutes_positive',
      sql`${t.runtimeMinutes} is null or ${t.runtimeMinutes} > 0`,
    ),
    check('movies_poster_failures_nonnegative', sql`${t.posterFailures} >= 0`),
    check(
      'movies_backdrop_failures_nonnegative',
      sql`${t.backdropFailures} >= 0`,
    ),
    check(
      'movies_backdrop_full_failures_nonnegative',
      sql`${t.backdropFullFailures} >= 0`,
    ),
    index('movies_created_at_id_idx').on(t.createdAt, t.id),
    check(
      'movies_age_rating_nonempty',
      sql`${t.ageRating} is null or length(btrim(${t.ageRating})) > 0`,
    ),
    check(
      'movies_tmdb_score_range',
      sql`${t.tmdbScore} is null or ${t.tmdbScore} between 0 and 10`,
    ),
    check(
      'movies_details_failures_nonnegative',
      sql`${t.detailsFailures} >= 0`,
    ),
    // The details worker's due query: never fetched first, newest first, then by next fetch.
    index('movies_details_never_fetched_idx')
      .on(t.createdAt.desc(), t.id.desc())
      .where(sql`${t.detailsNextFetchAt} is null`),
    index('movies_details_next_fetch_at_idx')
      .on(t.detailsNextFetchAt)
      .where(sql`${t.detailsNextFetchAt} is not null`),
  ],
)

// One row per TMDB TV series ID. Seasons are numbers on episodes rather than a separate table.
export const cinemaSeries = cinemaSchema.table(
  'series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id').notNull().unique(),
    title: text('title').notNull(),
    overview: text('overview').notNull().default(''),
    firstAirYear: integer('first_air_year'),
    // ISO 639-1 code from TMDB, null until known.
    originalLanguage: text('original_language'),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    posterSyncedPath: text('poster_synced_path'),
    backdropSyncedPath: text('backdrop_synced_path'),
    // Failed copies in a row for each art slot, when the art worker may try again, and the
    // TMDB path it gave up on after repeated 404s. A new path is tried again.
    posterFailures: integer('poster_failures').notNull().default(0),
    posterNextTryAt: timestamp('poster_next_try_at', { withTimezone: true }),
    posterGaveUpPath: text('poster_gave_up_path'),
    backdropFailures: integer('backdrop_failures').notNull().default(0),
    backdropNextTryAt: timestamp('backdrop_next_try_at', {
      withTimezone: true,
    }),
    backdropGaveUpPath: text('backdrop_gave_up_path'),
    // A second copy of the backdrop at TMDB original size, for heroes and title pages. The
    // backdrop slot above holds a smaller copy that cards use and heroes show first.
    backdropFullSyncedPath: text('backdrop_full_synced_path'),
    backdropFullFailures: integer('backdrop_full_failures')
      .notNull()
      .default(0),
    backdropFullNextTryAt: timestamp('backdrop_full_next_try_at', {
      withTimezone: true,
    }),
    backdropFullGaveUpPath: text('backdrop_full_gave_up_path'),
    posterObjectId: text('poster_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    backdropObjectId: text('backdrop_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    backdropFullObjectId: text('backdrop_full_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    // TMDB details kept by the details worker. Age rating is the US certification, and the
    // score is the TMDB vote average, null when no one has voted.
    ageRating: text('age_rating'),
    tmdbScore: real('tmdb_score'),
    trailers: jsonb('trailers').$type<StoredTrailer[]>().notNull().default([]),
    // Failed details fetches in a row, and when the details worker fetches next. Null means
    // never fetched, which the worker handles first.
    detailsFailures: integer('details_failures').notNull().default(0),
    detailsNextFetchAt: timestamp('details_next_fetch_at', {
      withTimezone: true,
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
    check('series_poster_failures_nonnegative', sql`${t.posterFailures} >= 0`),
    check(
      'series_backdrop_failures_nonnegative',
      sql`${t.backdropFailures} >= 0`,
    ),
    check(
      'series_backdrop_full_failures_nonnegative',
      sql`${t.backdropFullFailures} >= 0`,
    ),
    check('series_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check(
      'series_first_air_year_positive',
      sql`${t.firstAirYear} is null or ${t.firstAirYear} > 0`,
    ),
    index('series_created_at_id_idx').on(t.createdAt, t.id),
    check(
      'series_age_rating_nonempty',
      sql`${t.ageRating} is null or length(btrim(${t.ageRating})) > 0`,
    ),
    check(
      'series_tmdb_score_range',
      sql`${t.tmdbScore} is null or ${t.tmdbScore} between 0 and 10`,
    ),
    check(
      'series_details_failures_nonnegative',
      sql`${t.detailsFailures} >= 0`,
    ),
    // The details worker's due query: never fetched first, newest first, then by next fetch.
    index('series_details_never_fetched_idx')
      .on(t.createdAt.desc(), t.id.desc())
      .where(sql`${t.detailsNextFetchAt} is null`),
    index('series_details_next_fetch_at_idx')
      .on(t.detailsNextFetchAt)
      .where(sql`${t.detailsNextFetchAt} is not null`),
  ],
)

// One row per TMDB episode ID, belonging to a series. Season 0 is allowed for specials.
export const cinemaEpisodes = cinemaSchema.table(
  'episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seriesId: uuid('series_id')
      .notNull()
      .references(() => cinemaSeries.id, { onDelete: 'cascade' }),
    tmdbId: integer('tmdb_id').notNull().unique(),
    seasonNumber: integer('season_number').notNull(),
    episodeNumber: integer('episode_number').notNull(),
    title: text('title').notNull(),
    overview: text('overview').notNull().default(''),
    runtimeMinutes: integer('runtime_minutes'),
    airDate: date('air_date', { mode: 'string' }),
    stillPath: text('still_path'),
    stillSyncedPath: text('still_synced_path'),
    // Failed copies in a row for each art slot, when the art worker may try again, and the
    // TMDB path it gave up on after repeated 404s. A new path is tried again.
    stillFailures: integer('still_failures').notNull().default(0),
    stillNextTryAt: timestamp('still_next_try_at', { withTimezone: true }),
    stillGaveUpPath: text('still_gave_up_path'),
    stillObjectId: text('still_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('episodes_still_failures_nonnegative', sql`${t.stillFailures} >= 0`),
    check('episodes_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check('episodes_season_number_nonnegative', sql`${t.seasonNumber} >= 0`),
    check('episodes_episode_number_positive', sql`${t.episodeNumber} >= 1`),
    check(
      'episodes_runtime_minutes_positive',
      sql`${t.runtimeMinutes} is null or ${t.runtimeMinutes} > 0`,
    ),
    uniqueIndex('episodes_series_season_episode_unique').on(
      t.seriesId,
      t.seasonNumber,
      t.episodeNumber,
    ),
  ],
)

// Media files

// One row per stored video file in the Cinema library. Its objects are its video variants, audio
// tracks and subtitles, and their sizes live in iam.object_claims. Unmatched files leave both movieId and episodeId null. At most one
// original file is allowed per movie or episode; future transcoded copies add new kinds.
export const cinemaMediaFiles = cinemaSchema.table(
  'media_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    filename: text('filename').notNull(),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'set null',
    }),
    episodeId: uuid('episode_id').references(() => cinemaEpisodes.id, {
      onDelete: 'set null',
    }),
    kind: cinemaMediaFileKind('kind').notNull().default('original'),
    // Probed quality, set together for downloaded copies and null for hand uploads.
    height: integer('height'),
    videoCodec: cinemaVideoCodec('video_codec'),
    durationMs: bigint('duration_ms', { mode: 'bigint' }),
    matchedPreset: cinemaQualityPreset('matched_preset'),
    // When the upgrade worker last looked for a better copy, null until it first does.
    upgradeCheckedAt: timestamp('upgrade_checked_at', { withTimezone: true }),
    // The conversion rule the downloader made the file with, null for files from before it was
    // reported. The backfill re-downloads files below the current one.
    conversionRuleVersion: integer('conversion_rule_version'),
    backfillState: cinemaBackfillState('backfill_state'),
    backfillReason: cinemaBackfillReason('backfill_reason'),
    // Copy kinds that failed for this file and are not wanted again. A copy rule change clears
    // it in its own migration, so those copies are tried again.
    failedCopyKinds: text('failed_copy_kinds')
      .array()
      .$type<CopyKind[]>()
      .notNull()
      .$defaultFn(() => []),
    // Copies a finished download will still add, counted toward the library at their estimated
    // size until each is added or skipped, or until pendingCopiesUntil passes.
    pendingCopyKinds: text('pending_copy_kinds')
      .array()
      .$type<CopyKind[]>()
      .notNull()
      .$defaultFn(() => []),
    pendingCopiesUntil: timestamp('pending_copies_until', {
      withTimezone: true,
    }),
    // Failed match tries in a row for an unmatched file, and when the matcher may try it again.
    matchFailures: integer('match_failures').notNull().default(0),
    nextMatchAt: timestamp('next_match_at', { withTimezone: true }),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'media_files_match_failures_nonnegative',
      sql`${t.matchFailures} >= 0`,
    ),
    check(
      'media_files_at_most_one_target',
      sql`not (${t.movieId} is not null and ${t.episodeId} is not null)`,
    ),
    check(
      'media_files_quality_set_together',
      sql`(${t.height} is null) = (${t.videoCodec} is null)
        and (${t.height} is null) = (${t.durationMs} is null)
        and (${t.height} is null) = (${t.matchedPreset} is null)`,
    ),
    check(
      'media_files_height_positive',
      sql`${t.height} is null or ${t.height} > 0`,
    ),
    check(
      'media_files_duration_ms_positive',
      sql`${t.durationMs} is null or ${t.durationMs} > 0`,
    ),
    check(
      'media_files_failed_copy_kinds_known',
      sql`${t.failedCopyKinds} <@ ${sql.raw(
        `array[${COPY_KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[]`,
      )}`,
    ),
    check(
      'media_files_pending_copy_kinds_known',
      sql`${t.pendingCopyKinds} <@ ${sql.raw(
        `array[${COPY_KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[]`,
      )}`,
    ),
    check(
      'media_files_conversion_rule_version_positive',
      sql`${t.conversionRuleVersion} is null or ${t.conversionRuleVersion} > 0`,
    ),
    uniqueIndex('media_files_one_original_per_movie')
      .on(t.movieId)
      .where(sql`${t.movieId} is not null and ${t.kind} = 'original'`),
    uniqueIndex('media_files_one_original_per_episode')
      .on(t.episodeId)
      .where(sql`${t.episodeId} is not null and ${t.kind} = 'original'`),
    index('media_files_unmatched_added_at_idx')
      .on(t.addedAt, t.id)
      .where(sql`${t.movieId} is null and ${t.episodeId} is null`),
  ],
)

// Video variants

// One row per stored video fMP4 of a media file, which HLS playlists list as variants. Codec,
// size and dynamic range are read from each object's own header. Deleting a media file
// cascades its variant rows; callers must release the Gateway objects first.
export const cinemaVideoVariants = cinemaSchema.table(
  'video_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaFileId: uuid('media_file_id')
      .notNull()
      .references(() => cinemaMediaFiles.id, { onDelete: 'cascade' }),
    objectId: text('object_id')
      .notNull()
      .unique()
      .references(() => iamObjectClaims.objectId, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('video_variants_media_file_id_idx').on(t.mediaFileId, t.createdAt),
  ],
)

// Object layouts

// The parsed layout of one stored fMP4 (video variant, audio track or AAC fallback), saved once
// because objects never change, so playlists build without Gateway reads. Codec is the
// RFC 6381 string; picture size and video range are null for audio.
export const cinemaObjectLayouts = cinemaSchema.table('object_layouts', {
  objectId: text('object_id')
    .primaryKey()
    .references(() => iamObjectClaims.objectId, { onDelete: 'cascade' }),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  // Null when the object has no moov box.
  initLength: integer('init_length'),
  codec: text('codec'),
  width: integer('width'),
  height: integer('height'),
  videoRange: cinemaVideoRange('video_range'),
  // Average frames per second. Null for audio and for video read before this was saved.
  frameRate: real('frame_rate'),
  // E-AC-3 audio whose dec3 header marks Dolby Atmos.
  atmos: boolean('atmos').notNull().default(false),
  fragments: jsonb('fragments').$type<StoredFragment[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// Subtitle tracks

// One row per stored WebVTT subtitle object attached to a Cinema media file. Deleting a
// media file cascades its subtitle rows; callers must release the Gateway objects first.
export const cinemaSubtitleTracks = cinemaSchema.table(
  'subtitle_tracks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaFileId: uuid('media_file_id')
      .notNull()
      .references(() => cinemaMediaFiles.id, { onDelete: 'cascade' }),
    objectId: text('object_id')
      .notNull()
      .unique()
      .references(() => iamObjectClaims.objectId, { onDelete: 'restrict' }),
    language: text('language'),
    label: text('label').notNull().default(''),
    isDefault: boolean('is_default').notNull().default(false),
    isForced: boolean('is_forced').notNull().default(false),
    source: cinemaSubtitleSource('source').notNull().default('manual'),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'subtitle_tracks_language_nonempty',
      sql`${t.language} is null or length(btrim(${t.language})) > 0`,
    ),
    index('subtitle_tracks_media_file_id_idx').on(t.mediaFileId),
  ],
)

// Audio tracks discovered on a media file, with an optional claimed object ID for an
// extracted audio rendition.
export const cinemaAudioTracks = cinemaSchema.table(
  'audio_tracks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaFileId: uuid('media_file_id')
      .notNull()
      .references(() => cinemaMediaFiles.id, { onDelete: 'cascade' }),
    streamIndex: integer('stream_index').notNull(),
    language: text('language'),
    label: text('label').notNull().default(''),
    codec: text('codec').notNull().default(''),
    channels: integer('channels').notNull().default(2),
    isDefault: boolean('is_default').notNull().default(false),
    objectId: text('object_id')
      .unique()
      .references(() => iamObjectClaims.objectId, { onDelete: 'restrict' }),
    // A stereo or 5.1 AAC copy for players that cannot decode the stored track.
    aacFallbackObjectId: text('aac_fallback_object_id')
      .unique()
      .references(() => iamObjectClaims.objectId, { onDelete: 'restrict' }),
    // A two-channel AAC copy of a surround track, for players limited to stereo.
    stereoFallbackObjectId: text('stereo_fallback_object_id').unique(),
    // Set when no stereo fallback can be made, so the track is not tried again.
    stereoFallbackFailed: boolean('stereo_fallback_failed')
      .notNull()
      .default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Named by hand: the generated name is over the 63 characters Postgres keeps.
    foreignKey({
      name: 'audio_tracks_stereo_fallback_object_id_fk',
      columns: [t.stereoFallbackObjectId],
      foreignColumns: [iamObjectClaims.objectId],
    }).onDelete('restrict'),
    check('audio_tracks_stream_index_nonnegative', sql`${t.streamIndex} >= 0`),
    check('audio_tracks_channels_positive', sql`${t.channels} > 0`),
    check(
      'audio_tracks_fallback_needs_object',
      sql`${t.aacFallbackObjectId} is null or ${t.objectId} is not null`,
    ),
    check(
      'audio_tracks_stereo_fallback_needs_object',
      sql`${t.stereoFallbackObjectId} is null or ${t.objectId} is not null`,
    ),
    check(
      'audio_tracks_stereo_fallback_surround_only',
      sql`${t.channels} > 2 or (${t.stereoFallbackObjectId} is null and not ${t.stereoFallbackFailed})`,
    ),
    check(
      'audio_tracks_stereo_fallback_not_failed',
      sql`${t.stereoFallbackObjectId} is null or not ${t.stereoFallbackFailed}`,
    ),
    uniqueIndex('audio_tracks_media_file_stream_index_unique').on(
      t.mediaFileId,
      t.streamIndex,
    ),
    index('audio_tracks_media_file_id_idx').on(t.mediaFileId),
  ],
)

// Watch progress

// Per-user playback state attached to a movie or episode rather than a file, so replacing a
// file or adding transcoded copies keeps everyone's place.
export const cinemaWatchProgress = cinemaSchema.table(
  'watch_progress',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'cascade',
    }),
    episodeId: uuid('episode_id').references(() => cinemaEpisodes.id, {
      onDelete: 'cascade',
    }),
    positionMs: bigint('position_ms', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    durationMs: bigint('duration_ms', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    finished: boolean('finished').notNull().default(false),
    watchCount: integer('watch_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'watch_progress_exactly_one_target',
      sql`(${t.movieId} is not null) <> (${t.episodeId} is not null)`,
    ),
    check('watch_progress_position_ms_nonnegative', sql`${t.positionMs} >= 0`),
    check('watch_progress_duration_ms_nonnegative', sql`${t.durationMs} >= 0`),
    check('watch_progress_watch_count_nonnegative', sql`${t.watchCount} >= 0`),
    uniqueIndex('watch_progress_user_movie_unique')
      .on(t.userId, t.movieId)
      .where(sql`${t.movieId} is not null`),
    uniqueIndex('watch_progress_user_episode_unique')
      .on(t.userId, t.episodeId)
      .where(sql`${t.episodeId} is not null`),
    index('watch_progress_user_updated_at_idx').on(t.userId, t.updatedAt),
  ],
)
