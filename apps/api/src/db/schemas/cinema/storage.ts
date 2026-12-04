import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'

import { user } from '../auth.js'
import { cinemaEpisodes, cinemaMediaFiles, cinemaMovies } from '../cinema.js'
import { cinemaSchema } from '../namespaces.js'

// Tables in the cinema Postgres schema that keep the shared library under its storage cap:
// a log of playback links handed out, which tells eviction what is cold, and a record of
// each eviction for the Portal.

// Enums

// A streaming link, or an Apple offline download link.
export const cinemaPlaybackEventKind = cinemaSchema.enum(
  'playback_event_kind',
  ['playback', 'offline_download'],
)

// Playback events

// One row per playback or offline download link handed out, kept forever so later rules can
// be backfilled from it. The file goes null when it is deleted; the title and viewer stay.
export const cinemaPlaybackEvents = cinemaSchema.table(
  'playback_events',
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
    mediaFileId: uuid('media_file_id').references(() => cinemaMediaFiles.id, {
      onDelete: 'set null',
    }),
    kind: cinemaPlaybackEventKind('kind').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'playback_events_exactly_one_target',
      sql`(${t.movieId} is not null) <> (${t.episodeId} is not null)`,
    ),
    // Serves the latest event per file for eviction ranking.
    index('playback_events_media_file_created_at_idx')
      .on(t.mediaFileId, t.createdAt.desc())
      .where(sql`${t.mediaFileId} is not null`),
  ],
)

// Evictions

// One row per file the eviction worker deleted. The title is saved at eviction time so the
// row still reads after the catalog entry is gone; the links go null then.
export const cinemaEvictions = cinemaSchema.table(
  'evictions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'set null',
    }),
    episodeId: uuid('episode_id').references(() => cinemaEpisodes.id, {
      onDelete: 'set null',
    }),
    displayTitle: text('display_title').notNull(),
    // Video plus subtitles freed.
    sizeBytes: bigint('size_bytes', { mode: 'bigint' }).notNull(),
    lastActivityAt: timestamp('last_activity_at', {
      withTimezone: true,
    }).notNull(),
    evictedAt: timestamp('evicted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'evictions_at_most_one_target',
      sql`not (${t.movieId} is not null and ${t.episodeId} is not null)`,
    ),
    check('evictions_size_bytes_nonnegative', sql`${t.sizeBytes} >= 0`),
    index('evictions_evicted_at_idx').on(t.evictedAt, t.id),
  ],
)
