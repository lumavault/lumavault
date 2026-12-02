import type { cinemaSources } from '#/db/schemas/cinema/sources.js'

/** A registered source add-on row in cinema.sources. */
export type SourceRow = typeof cinemaSources.$inferSelect

/** What it takes to register a source add-on. */
export type NewSource = Pick<
  typeof cinemaSources.$inferInsert,
  'manifestUrl' | 'name'
>
