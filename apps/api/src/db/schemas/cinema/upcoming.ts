import { TMDB_SERIES_STATUSES } from '#/lib/tmdb/index.js'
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

import { cinemaSchema } from '../namespaces.js'

// Announced episodes of every library or My List series, kept by a daily TMDB sweep so Cinema
// knows about new episodes before anyone asks. Rows name a series by TMDB ID, so a series only
// on My List needs no library row.

export const cinemaUpcomingSeriesStatus = cinemaSchema.enum(
  'upcoming_series_status',
  TMDB_SERIES_STATUSES,
)

// One episode TMDB lists for a series. airDate is YYYY-MM-DD, or null when TMDB has no date.
export type StoredUpcomingEpisode = {
  seasonNumber: number
  episodeNumber: number
  tmdbEpisodeId: number
  title: string
  airDate: string | null
}

// One row per series. A save replaces the episodes; baseline_seasons are the season numbers
// seen on the first read and never change, so a season TMDB lists later counts as new.
export const cinemaUpcomingSeries = cinemaSchema.table(
  'upcoming_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    // Relative TMDB image path, as TMDB sent it.
    posterPath: text('poster_path'),
    // Null when TMDB sent no status or one Cinema does not know.
    status: cinemaUpcomingSeriesStatus('status'),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull().defaultNow(),
    episodes: jsonb('episodes')
      .$type<StoredUpcomingEpisode[]>()
      .notNull()
      .default([]),
    baselineSeasons: integer('baseline_seasons').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('upcoming_series_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    uniqueIndex('upcoming_series_tmdb_id_unique').on(t.tmdbId),
    index('upcoming_series_due_at_idx').on(t.dueAt),
  ],
)
