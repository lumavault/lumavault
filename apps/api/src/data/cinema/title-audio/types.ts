import type { TitleKind } from '#/data/cinema/title.js'
import type { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'

/** A title's saved main audio language in cinema.title_audio. */
export type TitleAudioRow = typeof cinemaTitleAudio.$inferSelect

/** A movie or series named by kind and TMDB ID, in the library or not. */
export interface AudioTitle {
  kind: TitleKind
  tmdbId: number
}
