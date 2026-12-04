import type { DbOrTx } from '#/db/index.js'
import { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'

import type { QualitySettingsPresets, QualitySettingsRow } from './types.js'

/** Sets the preset each mode downloads at, creating the single row if it is missing. */
export async function updateQualitySettings(
  db: DbOrTx,
  presets: QualitySettingsPresets,
): Promise<QualitySettingsRow> {
  const [row] = await db
    .insert(cinemaQualitySettings)
    .values(presets)
    .onConflictDoUpdate({ target: cinemaQualitySettings.id, set: presets })
    .returning()
  return row!
}
