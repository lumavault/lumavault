import type { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'

/** The single row in cinema.quality_settings. */
export type QualitySettingsRow = typeof cinemaQualitySettings.$inferSelect

/** The presets a Super-Admin sets, one per mode that is not Play now. */
export type QualitySettingsPresets = Pick<
  QualitySettingsRow,
  'whenReadyPreset' | 'waitForQualityPreset' | 'upgradePreset'
>
