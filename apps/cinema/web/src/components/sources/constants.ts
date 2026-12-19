// How often the Discovery title page refreshes request statuses while one is Requested or Preparing.
export const REQUEST_STATUS_REFRESH_MS = 5_000

// How often the Play now watch page asks again while the title is still preparing.
export const RELAY_PLAYBACK_REFRESH_MS = 1_000

// Audio languages a viewer can ask for after the title's original one, as ISO 639-1 codes.
export const AUDIO_LANGUAGES = [
  'en',
  'hi',
  'es',
  'fr',
  'de',
  'ja',
  'ko',
] as const
