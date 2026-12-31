import { sql } from 'drizzle-orm'
import {
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { user } from '../auth.js'
import { cinemaSchema } from '../namespaces.js'

// What auto-queue must not queue again. Rows name an episode by its series' TMDB ID, so it
// needs no library row.

// Episodes someone cancelled. A row with no viewer skips the episode for every viewer, which is
// what a Super-Admin's cancel records.
export const cinemaSkippedEpisodes = cinemaSchema.table(
  'skipped_episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    tmdbSeriesId: integer('tmdb_series_id').notNull(),
    seasonNumber: integer('season_number').notNull(),
    episodeNumber: integer('episode_number').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Two indexes, since one would let the rows with no viewer repeat. drizzle-kit cannot read
    // back NULLS NOT DISTINCT, so a schema push would never settle with it.
    uniqueIndex('skipped_episodes_viewer_unique')
      .on(t.userId, t.tmdbSeriesId, t.seasonNumber, t.episodeNumber)
      .where(sql`${t.userId} is not null`),
    uniqueIndex('skipped_episodes_everyone_unique')
      .on(t.tmdbSeriesId, t.seasonNumber, t.episodeNumber)
      .where(sql`${t.userId} is null`),
  ],
)

// Episodes the new-season rule queued for each viewer, kept after they are watched and deleted
// so it queues each only once.
export const cinemaNewSeasonQueue = cinemaSchema.table(
  'new_season_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    tmdbSeriesId: integer('tmdb_series_id').notNull(),
    seasonNumber: integer('season_number').notNull(),
    episodeNumber: integer('episode_number').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('new_season_queue_user_episode_unique').on(
      t.userId,
      t.tmdbSeriesId,
      t.seasonNumber,
      t.episodeNumber,
    ),
  ],
)
