// Home's genre shelves: the biggest genres in the library, each newest added first.
import { ShelfKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getGenreTitleCounts } from '#/data/cinema/genre/get-genre-title-counts.js'
import { getGenreMovies } from '#/data/cinema/movie/get-home-movies.js'
import { getGenreSeries } from '#/data/cinema/series/get-home-series.js'
import type { DbOrTx } from '#/db/index.js'

import {
  HOME_GENRE_SHELVES,
  HOME_MIN_SHELF_TITLES,
  HOME_ROW_LIMIT,
} from './constants.js'
import {
  mergeLatest,
  type CatalogEntry,
  type HomeShelf,
} from './home-convert.js'

// Ranks genres once, then loads every chosen genre's titles in one movie and one series query.
export async function buildGenreShelves(
  db: DbOrTx,
  userId: string,
): Promise<HomeShelf<CatalogEntry>[]> {
  const genres = await getGenreTitleCounts(db, {
    minTitles: HOME_MIN_SHELF_TITLES,
    limit: HOME_GENRE_SHELVES,
  })
  const options = {
    userId,
    genreIds: genres.map((genre) => genre.id),
    limitPerGenre: HOME_ROW_LIMIT,
  }
  const [movies, series] = await Promise.all([
    getGenreMovies(db, options),
    getGenreSeries(db, options),
  ])
  const shelves = genres.map((genre) => ({
    kind: ShelfKind.GENRE,
    title: genre.name,
    genreId: genre.id,
    entries: mergeLatest<CatalogEntry>(
      [
        ...movies
          .filter((row) => row.genreId === genre.id)
          .map(({ movie }) => ({
            sortAt: movie.addedAt,
            id: movie.id,
            value: { kind: 'movie' as const, movie },
          })),
        ...series
          .filter((row) => row.genreId === genre.id)
          .map((row) => ({
            sortAt: row.series.addedAt,
            id: row.series.id,
            value: { kind: 'series' as const, series: row.series },
          })),
      ],
      HOME_ROW_LIMIT,
    ),
  }))
  // A file removed between the ranking and the card queries can drop a genre below the
  // minimum; its slot is left empty rather than refilled, as this is rare.
  return shelves.filter(
    (shelf) => shelf.entries.length >= HOME_MIN_SHELF_TITLES,
  )
}
