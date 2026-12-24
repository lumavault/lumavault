import type { AddonPackScope, AddonReleaseType } from '#/lib/addons/types.js'
import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { cinemaQualityPreset } from '../cinema.js'
import { cinemaSchema } from '../namespaces.js'
import { cinemaSources } from './sources.js'

// Tables in the cinema Postgres schema for torrent release history: which info hashes
// succeeded, failed, or lacked a language for a movie, season, or multi-season pack. Rows keep no foreign key
// to media_files so history survives eviction and upgrades.

export const cinemaReleaseHistoryStatus = cinemaSchema.enum(
  'release_history_status',
  ['good', 'bad'],
)

// One row per torrent info hash tried for a movie, a series season, or a complete series
// pack (seasonNumber null). Three partial unique indexes cover the three target shapes so
// upserts conflict cleanly even when seasonNumber is null.
export const cinemaReleaseHistory = cinemaSchema.table(
  'release_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbMovieId: integer('tmdb_movie_id'),
    tmdbSeriesId: integer('tmdb_series_id'),
    seasonNumber: integer('season_number'),
    infoHash: text('info_hash').notNull(),
    // Null when all that is known is a language the release lacks.
    status: cinemaReleaseHistoryStatus('status'),
    // Audio languages the release was found to lack, in the form a track's tag is compared in.
    // One episode of a pack speaks for the whole pack.
    missingAudio: text('missing_audio')
      .array()
      .notNull()
      .$defaultFn(() => []),
    successCount: integer('success_count').notNull().default(0),
    failureCount: integer('failure_count').notNull().default(0),
    stallCount: integer('stall_count').notNull().default(0),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    sourceId: uuid('source_id').references(() => cinemaSources.id, {
      onDelete: 'set null',
    }),
    trackers: jsonb('trackers').$type<string[]>().notNull().default([]),
    packScope: text('pack_scope').$type<AddonPackScope>(),
    matchedPreset: cinemaQualityPreset('matched_preset'),
    videoCodec: text('video_codec'),
    container: text('container'),
    releaseType: text('release_type').$type<AddonReleaseType>(),
    releaseGroup: text('release_group'),
    bingeGroup: text('binge_group'),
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
      'release_history_exactly_one_target',
      sql`(${t.tmdbMovieId} is not null and ${t.tmdbSeriesId} is null and ${t.seasonNumber} is null)
        or (${t.tmdbMovieId} is null and ${t.tmdbSeriesId} is not null)`,
    ),
    check(
      'release_history_tmdb_movie_id_positive',
      sql`${t.tmdbMovieId} is null or ${t.tmdbMovieId} > 0`,
    ),
    check(
      'release_history_tmdb_series_id_positive',
      sql`${t.tmdbSeriesId} is null or ${t.tmdbSeriesId} > 0`,
    ),
    check(
      'release_history_season_number_nonnegative',
      sql`${t.seasonNumber} is null or ${t.seasonNumber} >= 0`,
    ),
    check(
      'release_history_counts_nonnegative',
      sql`${t.successCount} >= 0 and ${t.failureCount} >= 0 and ${t.stallCount} >= 0`,
    ),
    check(
      'release_history_info_hash_valid',
      sql`${t.infoHash} ~ '^[0-9a-f]{40}$'`,
    ),
    check(
      'release_history_pack_scope_valid',
      sql`${t.packScope} is null or ${t.packScope} in ('episode', 'season', 'series')`,
    ),
    uniqueIndex('release_history_movie_hash_unique')
      .on(t.tmdbMovieId, t.infoHash)
      .where(sql`${t.tmdbMovieId} is not null`),
    uniqueIndex('release_history_series_season_hash_unique')
      .on(t.tmdbSeriesId, t.seasonNumber, t.infoHash)
      .where(
        sql`${t.tmdbSeriesId} is not null and ${t.seasonNumber} is not null`,
      ),
    uniqueIndex('release_history_series_pack_hash_unique')
      .on(t.tmdbSeriesId, t.infoHash)
      .where(sql`${t.tmdbSeriesId} is not null and ${t.seasonNumber} is null`),
    index('release_history_series_status_last_used_idx')
      .on(t.tmdbSeriesId, t.status, t.lastUsedAt.desc())
      .where(sql`${t.tmdbSeriesId} is not null`),
  ],
)
