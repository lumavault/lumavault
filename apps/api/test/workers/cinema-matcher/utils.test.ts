import type { TmdbSearchResult } from '#/lib/tmdb/index.js'
import {
  parseMediaFilename,
  pickConfidentCatalogHit,
} from '#/workers/cinema-matcher/index.js'
import { describe, expect, it } from 'vitest'

const FIXED_NOW = () => Date.UTC(2026, 10, 28)

describe('parseMediaFilename', () => {
  it.each([
    [
      'Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.H.265.mp4',
      { kind: 'movie', title: 'Dune Part Two', year: 2024 },
    ],
    [
      'The Matrix (1999).mp4',
      { kind: 'movie', title: 'The Matrix', year: 1999 },
    ],
    [
      'Inception [2010] [1080p].mov',
      { kind: 'movie', title: 'Inception', year: 2010 },
    ],
    [
      '2001.A.Space.Odyssey.1968.Remux.mp4',
      { kind: 'movie', title: '2001 A Space Odyssey', year: 1968 },
    ],
    [
      'Blade.Runner.2049.2017.2160p.mp4',
      { kind: 'movie', title: 'Blade Runner 2049', year: 2017 },
    ],
    [
      'Blade.Runner.2049.2160p.WEB-DL.mp4',
      { kind: 'movie', title: 'Blade Runner 2049', year: null },
    ],
    ['1917.2019.1080p.mp4', { kind: 'movie', title: '1917', year: 2019 }],
    ['1917.mp4', { kind: 'movie', title: '1917', year: null }],
    [
      'Spider-Man.No.Way.Home.2021.1080p.mp4',
      { kind: 'movie', title: 'Spider-Man No Way Home', year: 2021 },
    ],
    [
      'Interstellar.1080p.BluRay.x264.mp4',
      { kind: 'movie', title: 'Interstellar', year: null },
    ],
    ['Video.1920x1080.mp4', { kind: 'movie', title: 'Video', year: null }],
  ] as const)('parses movie filename %s', (filename, expected) => {
    expect(parseMediaFilename(filename, FIXED_NOW)).toEqual(expected)
  })

  it.each([
    [
      'Breaking.Bad.S01E02.720p.BluRay.mp4',
      {
        kind: 'episode',
        title: 'Breaking Bad',
        year: null,
        seasonNumber: 1,
        episodeNumber: 2,
      },
    ],
    [
      'Severance - S01E01 - Good News About Hell.mp4',
      {
        kind: 'episode',
        title: 'Severance',
        year: null,
        seasonNumber: 1,
        episodeNumber: 1,
      },
    ],
    [
      'Doctor.Who.2005.S01E01.Rose.mp4',
      {
        kind: 'episode',
        title: 'Doctor Who',
        year: 2005,
        seasonNumber: 1,
        episodeNumber: 1,
      },
    ],
    [
      '1883.S01E01.1080p.mp4',
      {
        kind: 'episode',
        title: '1883',
        year: null,
        seasonNumber: 1,
        episodeNumber: 1,
      },
    ],
    [
      'Severance.S00E01.Special.mp4',
      {
        kind: 'episode',
        title: 'Severance',
        year: null,
        seasonNumber: 0,
        episodeNumber: 1,
      },
    ],
    [
      'Breaking.Bad.1x02.Cats.in.the.Bag.mp4',
      {
        kind: 'episode',
        title: 'Breaking Bad',
        year: null,
        seasonNumber: 1,
        episodeNumber: 2,
      },
    ],
    [
      'Severance Season 1 Episode 2.mov',
      {
        kind: 'episode',
        title: 'Severance',
        year: null,
        seasonNumber: 1,
        episodeNumber: 2,
      },
    ],
  ] as const)('parses episode filename %s', (filename, expected) => {
    expect(parseMediaFilename(filename, FIXED_NOW)).toEqual(expected)
  })

  it.each([
    'Breaking.Bad.S01E01E02.mp4',
    'Breaking.Bad.S01E01-E02.mp4',
    'Breaking.Bad.S01E01-02.mp4',
    'S01E01.mp4',
    'Show.S01E00.mp4',
    '.mp4',
    '   ',
  ])('returns null for ambiguous or invalid filename %s', (filename) => {
    expect(parseMediaFilename(filename, FIXED_NOW)).toBeNull()
  })
})

describe('pickConfidentCatalogHit', () => {
  const duneResults: TmdbSearchResult[] = [
    {
      tmdbId: 438631,
      kind: 'movie',
      title: 'Dune',
      overview: '',
      releaseYear: 2021,
      posterPath: null,
      backdropPath: null,
    },
    {
      tmdbId: 841,
      kind: 'movie',
      title: 'Dune',
      overview: '',
      releaseYear: 1984,
      posterPath: null,
      backdropPath: null,
    },
    {
      tmdbId: 693134,
      kind: 'movie',
      title: 'Dune: Part Two',
      overview: '',
      releaseYear: 2024,
      posterPath: null,
      backdropPath: null,
    },
  ]

  it('uses year to disambiguate identical titles and leaves yearless ties uncertain', () => {
    expect(
      pickConfidentCatalogHit(duneResults, {
        kind: 'movie',
        title: 'Dune',
        year: 2021,
      })?.tmdbId,
    ).toBe(438631)
    expect(
      pickConfidentCatalogHit(duneResults, {
        kind: 'movie',
        title: 'Dune',
        year: 1984,
      })?.tmdbId,
    ).toBe(841)
    expect(
      pickConfidentCatalogHit(duneResults, {
        kind: 'movie',
        title: 'Dune',
        year: null,
      }),
    ).toBeNull()
    expect(
      pickConfidentCatalogHit(duneResults, {
        kind: 'movie',
        title: 'Dune',
        year: 1995,
      }),
    ).toBeNull()
  })

  it('matches normalized punctuation, apostrophes, and leading articles with year', () => {
    const matrix: TmdbSearchResult[] = [
      {
        tmdbId: 603,
        kind: 'movie',
        title: 'The Matrix',
        overview: '',
        releaseYear: 1999,
        posterPath: null,
        backdropPath: null,
      },
    ]
    expect(
      pickConfidentCatalogHit(matrix, {
        kind: 'movie',
        title: 'Matrix',
        year: 1999,
      })?.tmdbId,
    ).toBe(603)

    const schindler: TmdbSearchResult[] = [
      {
        tmdbId: 424,
        kind: 'movie',
        title: "Schindler's List",
        overview: '',
        releaseYear: 1993,
        posterPath: null,
        backdropPath: null,
      },
    ]
    expect(
      pickConfidentCatalogHit(schindler, {
        kind: 'movie',
        title: 'Schindlers List',
        year: 1993,
      })?.tmdbId,
    ).toBe(424)
  })
})
