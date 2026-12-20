import type { TmdbTitleDetails } from '#/lib/tmdb/index.js'

/** A full TMDB details answer for a title, with overrides. */
export function titleDetails(
  overrides: Partial<TmdbTitleDetails> = {},
): TmdbTitleDetails {
  return {
    tmdbId: 603,
    title: 'The Matrix',
    overview: 'A hacker learns the truth.',
    releaseYear: 1999,
    posterPath: '/m.jpg',
    backdropPath: '/mb.jpg',
    genres: [
      { tmdbId: 28, name: 'Action' },
      { tmdbId: 878, name: 'Science Fiction' },
    ],
    ageRating: 'R',
    score: 8.2,
    cast: [
      {
        tmdbId: 6384,
        name: 'Keanu Reeves',
        profilePath: '/k.jpg',
        character: 'Neo',
      },
      {
        tmdbId: 2975,
        name: 'Laurence Fishburne',
        profilePath: null,
        character: '',
      },
    ],
    crew: [{ tmdbId: 9340, name: 'Lana Wachowski', profilePath: '/l.jpg' }],
    trailers: [
      { key: 'vKQi3bBA1y8', name: 'Official Trailer' },
      { key: 'm8e-FF8MsqU', name: 'Teaser' },
    ],
    similar: [
      {
        tmdbId: 604,
        kind: 'movie',
        title: 'The Matrix Reloaded',
        overview: 'Neo returns.',
        releaseYear: 2003,
        posterPath: '/r.jpg',
        backdropPath: null,
      },
      {
        tmdbId: 1399,
        kind: 'series',
        title: 'Some Series',
        overview: '',
        releaseYear: null,
        posterPath: null,
        backdropPath: '/b.jpg',
      },
    ],
    seasons: [],
    ...overrides,
  }
}
