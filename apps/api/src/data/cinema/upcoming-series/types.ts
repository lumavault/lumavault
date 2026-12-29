import type {
  cinemaUpcomingSeries,
  StoredUpcomingEpisode,
} from '#/db/schemas/cinema/upcoming.js'
import type { TmdbSeriesStatus } from '#/lib/tmdb/index.js'

export type UpcomingSeriesRow = typeof cinemaUpcomingSeries.$inferSelect

/** What one TMDB read of a series saves. */
export interface UpcomingSeriesSave {
  tmdbId: number
  title: string
  posterPath: string | null
  status: TmdbSeriesStatus | null
  dueAt: Date
  episodes: StoredUpcomingEpisode[]
  /** Season numbers TMDB lists now. Kept as the baseline only on the series' first save. */
  seasons: number[]
}
