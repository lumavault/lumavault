import type {
  cinemaGenres,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'

/** A genre row in cinema.genres, one per TMDB genre. */
export type GenreRow = typeof cinemaGenres.$inferSelect

/** A row in cinema.title_genres linking a movie or series to a genre. */
export type TitleGenreRow = typeof cinemaTitleGenres.$inferSelect

/** A genre with how many playable library titles it holds. */
export interface GenreTitleCount extends Pick<GenreRow, 'id' | 'name'> {
  titleCount: number
}
