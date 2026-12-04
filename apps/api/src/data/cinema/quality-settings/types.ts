import type { cinemaQualitySettings } from '#/db/schemas/cinema/quality.js'

/** The single row in cinema.quality_settings. */
export type QualitySettingsRow = typeof cinemaQualitySettings.$inferSelect
