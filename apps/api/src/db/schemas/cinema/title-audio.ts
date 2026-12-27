import { sql } from 'drizzle-orm'
import {
  check,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { cinemaSchema } from '../namespaces.js'
import { cinemaTitleKind } from './discovery.js'

// The main audio language chosen for a title, shared by the whole instance. A title with no row
// uses its original language. Rows name a title by kind and TMDB ID, since a title is usually
// requested before it is in the library.
export const cinemaTitleAudio = cinemaSchema.table(
  'title_audio',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: cinemaTitleKind('kind').notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    // ISO 639-1 code.
    language: text('language').notNull(),
    // When the language was last set.
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('title_audio_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    uniqueIndex('title_audio_kind_tmdb_id_unique').on(t.kind, t.tmdbId),
  ],
)
