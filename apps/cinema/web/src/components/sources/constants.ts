// How often the title page refreshes request statuses while one is Requested or Preparing.
export const REQUEST_STATUS_REFRESH_MS = 5_000

// How often the Play now watch page asks again while the title is still preparing.
export const RELAY_PLAYBACK_REFRESH_MS = 1_000

// Main audio languages a viewer can pick besides the title's original one, as ISO 639-1 codes.
export const AUDIO_LANGUAGES = [
  'en',
  'hi',
  'ta',
  'te',
  'es',
  'fr',
  'de',
  'ja',
  'ko',
] as const
