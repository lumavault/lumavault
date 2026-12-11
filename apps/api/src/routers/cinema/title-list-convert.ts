// Conversions for the title list RPCs between CinemaService wire types and the API's own values.
import type { PageCursor } from '#/data/sql.js'
import { parseInput, uuidSchema } from '#/lib/validation.js'

/** Validates that a decoded page cursor carries a UUID ID. */
export function assertUuidCursor(after: PageCursor | undefined): void {
  if (after) {
    parseInput(uuidSchema, after.id, 'page_token is not valid')
  }
}
