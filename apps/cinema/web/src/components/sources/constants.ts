// How often the title page refreshes request statuses while one is Requested or Preparing.
export const REQUEST_STATUS_REFRESH_MS = 5_000

// How often the Play now watch page asks again while the title is still preparing.
export const RELAY_PLAYBACK_REFRESH_MS = 1_000

// English originals never ask about audio, and get no extra words when they play in English.
export const ENGLISH = 'en'

// What a stored copy's languages hold for a track that does not say its language.
export const UNTAGGED_LANGUAGE = 'und'

// The most titles one status call takes, as the API allows.
export const MAX_STATUS_TARGETS = 1000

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
