import { sql } from 'drizzle-orm'
import { boolean, check, index, text, timestamp } from 'drizzle-orm/pg-core'

import { cinemaQualityPreset } from '../cinema.js'
import { iamObjectClaims } from '../iam.js'
import { cinemaSchema } from '../namespaces.js'

// Tables in the cinema Postgres schema for download quality: which preset each mode uses, and
// the objects of replaced copies waiting until every link handed out for them has expired.

// Quality settings

// Exactly one row, inserted by the migration. Play now always uses the play_now preset, so no
// other mode may pick it.
export const cinemaQualitySettings = cinemaSchema.table(
  'quality_settings',
  {
    id: boolean('id').primaryKey().default(true),
    whenReadyPreset: cinemaQualityPreset('when_ready_preset')
      .notNull()
      .default('4k'),
    waitForQualityPreset: cinemaQualityPreset('wait_for_quality_preset')
      .notNull()
      .default('1080p'),
    // Downloaded copies below this preset get upgraded.
    upgradePreset: cinemaQualityPreset('upgrade_preset')
      .notNull()
      .default('4k'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('quality_settings_single_row', sql`${t.id}`),
    check(
      'quality_settings_no_play_now',
      sql`'play_now' not in (${t.whenReadyPreset}, ${t.waitForQualityPreset}, ${t.upgradePreset})`,
    ),
  ],
)

// Pending releases

// One row per video or subtitle object of a copy an upgrade replaced. The object is released
// once its time comes; until then it still counts toward the library cap.
export const cinemaPendingReleases = cinemaSchema.table(
  'pending_releases',
  {
    objectId: text('object_id')
      .primaryKey()
      .references(() => iamObjectClaims.objectId, { onDelete: 'restrict' }),
    releaseAt: timestamp('release_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('pending_releases_release_at_idx').on(t.releaseAt)],
)
