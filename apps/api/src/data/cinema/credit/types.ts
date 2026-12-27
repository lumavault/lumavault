import type { PersonSummary } from '#/data/cinema/person/types.js'
import type {
  cinemaCreditRole,
  cinemaCredits,
} from '#/db/schemas/cinema/discovery.js'

/** A row in cinema.credits linking a person to a movie or series in one role. */
export type CreditRow = typeof cinemaCredits.$inferSelect

/** Cast, director (movies) or creator (series). */
export type CreditRole = (typeof cinemaCreditRole.enumValues)[number]

/** One credit a person holds on a movie or series. Exactly one of the two IDs is set. */
export interface PersonTitleCredit {
  movieId: string | null
  seriesId: string | null
  role: CreditRole
  /** Character name for a cast credit, null when TMDB has none or the credit is crew. */
  character: string | null
}

/** One credit of a title with its person, in position order within its role. */
export interface TitleCredit {
  person: PersonSummary
  role: CreditRole
  /** Character name for a cast credit, null when TMDB has none or the credit is crew. */
  character: string | null
  position: number
}
