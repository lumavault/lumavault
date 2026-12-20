import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { cinemaSchema } from '../namespaces.js'
import { cinemaTitleKind } from './discovery.js'

// Whether any source can provide a title outside the library, kept by a background sweep so
// pages never wait on sources. Rows name a title by kind and TMDB ID, so a title listed as
// similar by many library titles is checked once.

export const cinemaTitleAvailabilityAnswer = cinemaSchema.enum(
  'title_availability_answer',
  ['unchecked', 'yes', 'no'],
)

// One row per title. answer is the last yes or no a check gave; a check that failed keeps it
// and only moves due_at.
export const cinemaTitleAvailability = cinemaSchema.table(
  'title_availability',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: cinemaTitleKind('kind').notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    answer: cinemaTitleAvailabilityAnswer('answer')
      .notNull()
      .default('unchecked'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('title_availability_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    uniqueIndex('title_availability_kind_tmdb_id_unique').on(t.kind, t.tmdbId),
    index('title_availability_due_at_idx').on(t.dueAt),
  ],
)
