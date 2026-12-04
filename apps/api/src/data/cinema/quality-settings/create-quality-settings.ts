import type { DbOrTx } from '#/db/index.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'

/** Creates the single quality settings row with its defaults if it is missing. */
export async function createQualitySettingsIfMissing(
  db: DbOrTx,
): Promise<void> {
  await db.insert(cinemaQualitySettings).values({}).onConflictDoNothing()
}
