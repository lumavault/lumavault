import { boolean, text, timestamp, uuid } from 'drizzle-orm/pg-core'

import { cinemaSchema } from '../namespaces.js'

// Tables in the cinema Postgres schema for Cinema Sources: source add-ons registered by the
// Super-Admin.

// One row per registered source add-on, keyed by its manifest link.
export const cinemaSources = cinemaSchema.table('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  manifestUrl: text('manifest_url').notNull().unique(),
  // Name from the manifest.
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  // Error from the last check, null when it succeeded or has not run.
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
