import type { RequestModeValue } from '#/data/cinema/download-job/types.js'
import { createQualitySettingsIfMissing } from '#/data/cinema/quality-settings/create-quality-settings.js'
import { getQualitySettings } from '#/data/cinema/quality-settings/get-quality-settings.js'
import type { QualitySettingsRow } from '#/data/cinema/quality-settings/types.js'
import type { DbOrTx } from '#/db/index.js'
import type { QualityPreset } from '#/lib/addons/index.js'

/** The quality settings row, created with its defaults when it is missing. */
export async function loadQualitySettings(
  db: DbOrTx,
): Promise<QualitySettingsRow> {
  await createQualitySettingsIfMissing(db)
  const settings = await getQualitySettings(db)
  if (!settings) {
    throw new Error('quality settings row is missing after creating it')
  }
  return settings
}

/** The preset a mode ranks by. Play now always ranks by the watchable floor. */
export function presetForMode(
  mode: RequestModeValue,
  settings: QualitySettingsRow,
): QualityPreset {
  switch (mode) {
    case 'when_ready':
      return settings.whenReadyPreset
    case 'wait_for_quality':
      return settings.waitForQualityPreset
    case 'asap':
      return 'play_now'
  }
}
